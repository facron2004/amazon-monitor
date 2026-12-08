import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { loadEnv } from "./notifier.js";

loadEnv();

import cron from "node-cron";
import { sendDueNotificationSchedules } from "./notifier.js";
import { createApiApp } from "./server.js";
import { enqueueScheduledSpApiSyncs } from "./services/sp-api-scheduler.js";
import { isoDate } from "./pipeline.js";
import { attachCronDiagnostics, createExclusiveCronRunner } from "./scheduler.js";
import { sortKeywordsByPriority } from "./services/keyword-priority.js";
import { openServiceStore } from "./store/service-store.js";
import { SCHEMA_VERSION } from "./store/migrations.js";
import { startRuntimePruner } from "./store/runtime-pruner.js";
import { startWorker, stopWorker } from "./worker.js";
import {
  configureDesktopAgentRecoveryStarter,
  configureDesktopAgentStore,
  startRecoveryForJob,
} from "./services/desktop-agent-transport.js";
import { AgentRuntimeService } from "./services/agent-runtime-service.js";
import { recoverInterruptedAgentRuns } from "./services/agent-runtime-recovery.js";
import { closeSharedAmazonBrowser } from "./amazon/browser.js";

const port = Number(process.env.PORT ?? 4000);
const host = process.env.HOST ?? "127.0.0.1";
export const bootId = randomUUID();
// Set default WEB_DIST_PATH if not provided
if (!process.env.WEB_DIST_PATH) {
  try {
    process.env.WEB_DIST_PATH = fileURLToPath(new URL("../../web/dist", import.meta.url));
  } catch {
    // Fallback for production builds
    process.env.WEB_DIST_PATH = "apps/web/dist";
  }
}

const storeHandle = openServiceStore();
const store = storeHandle.store;
configureDesktopAgentStore(store);
try {
  recoverInterruptedAgentRuns(store);
} catch (error) {
  // 恢复中断的 Agent run 失败不应阻止 API 启动（这些 run 会在下次重启时再次被拾起）。
  console.error("[API] Failed to recover interrupted agent runs:", error);
}
const agentRuntime = new AgentRuntimeService(store);
configureDesktopAgentRecoveryStarter((run, freshnessInput) => {
  agentRuntime.start(run, freshnessInput);
});

let server: Server | null = null;
let workerStarted = false;
let cronTasks: Array<{ stop(): void }> = [];
let storeClosed = false;
let shutdownPromise: Promise<void> | null = null;
let stopPruner: (() => void) | null = null;

function interleaveByMarketplace<T extends { marketplace: string }>(items: readonly T[]): T[] {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const key = item.marketplace || "unknown";
    const list = buckets.get(key) ?? [];
    list.push(item);
    buckets.set(key, list);
  }
  const queues = [...buckets.values()];
  const interleaved: T[] = [];
  let index = 0;
  while (interleaved.length < items.length) {
    let added = false;
    for (const queue of queues) {
      if (index < queue.length) {
        interleaved.push(queue[index]);
        added = true;
      }
    }
    if (!added) break;
    index += 1;
  }
  return interleaved;
}

function sortKeywordsByPriorityAndMarketplace<T extends { priority: "S" | "A" | "B" | "C"; id: number; marketplace: string }>(
  keywords: readonly T[]
): T[] {
  const sorted = sortKeywordsByPriority(keywords);
  const result: T[] = [];
  for (const tier of ["S", "A", "B", "C"] as const) {
    const slice = sorted.filter((item) => item.priority === tier);
    result.push(...interleaveByMarketplace(slice));
  }
  return result;
}

function startCron() {
  if (process.env.ENABLE_CRON === "false" || cronTasks.length > 0) return;
  const keywordCollectionTask = cron.schedule(
    "0 9 * * *",
    createExclusiveCronRunner("daily-collection", async () => {
      const date = isoDate();
      // Keep S->A->B->C priority ordering while round-robin interleaving marketplaces per tier.
      const keywords = sortKeywordsByPriorityAndMarketplace(store.listKeywords({ status: "enabled" }));
      store.pushJobs("keyword", keywords, date);
    }),
    { timezone: "Asia/Shanghai", name: "daily-collection", noOverlap: true }
  );
  attachCronDiagnostics(keywordCollectionTask, "daily-collection");

  const categoryCollectionTask = cron.schedule(
    "15 9 * * *",
    createExclusiveCronRunner("daily-collection-categories", async () => {
      const date = isoDate();
      const categories = interleaveByMarketplace(store.listCategoryMonitors({ status: "enabled" }));
      store.pushJobs("category", categories, date);
    }),
    { timezone: "Asia/Shanghai", name: "daily-collection-categories", noOverlap: true }
  );
  attachCronDiagnostics(categoryCollectionTask, "daily-collection-categories");

  const reviewCollectionTask = cron.schedule(
    "30 9 * * *",
    createExclusiveCronRunner("daily-collection-reviews", async () => {
      const date = isoDate();
      // Review VOC: enqueue all active ASIN products; freshness TTL skips unchanged targets at run time.
      const reviewProducts = interleaveByMarketplace(store.listReviewCollectionTargets());
      store.pushJobs("review_voc", reviewProducts, date);
    }),
    { timezone: "Asia/Shanghai", name: "daily-collection-reviews", noOverlap: true }
  );
  attachCronDiagnostics(reviewCollectionTask, "daily-collection-reviews");

  const notificationTask = cron.schedule(
    "* * * * *",
    createExclusiveCronRunner("notifications", () => sendDueNotificationSchedules(store)),
    { timezone: "Asia/Shanghai", name: "notifications", noOverlap: true }
  );
  attachCronDiagnostics(notificationTask, "notifications");

  const spApiSalesTask = cron.schedule(
    "15 8 * * *",
    createExclusiveCronRunner("sp-api-sales-daily", () => {
      enqueueScheduledSpApiSyncs(store, "sales_daily");
    }),
    { timezone: "Asia/Shanghai", name: "sp-api-sales-daily", noOverlap: true }
  );
  attachCronDiagnostics(spApiSalesTask, "sp-api-sales-daily");

  const spApiInventoryTask = cron.schedule(
    "*/30 * * * *",
    createExclusiveCronRunner("sp-api-fba-incremental", () => {
      enqueueScheduledSpApiSyncs(store, "fba_incremental");
    }),
    { timezone: "Asia/Shanghai", name: "sp-api-fba-incremental", noOverlap: true }
  );
  attachCronDiagnostics(spApiInventoryTask, "sp-api-fba-incremental");

  const spApiReconcileTask = cron.schedule(
    "30 2 * * *",
    createExclusiveCronRunner("sp-api-fba-full-reconcile", () => {
      enqueueScheduledSpApiSyncs(store, "fba_full");
    }),
    { timezone: "Asia/Shanghai", name: "sp-api-fba-full-reconcile", noOverlap: true }
  );
  attachCronDiagnostics(spApiReconcileTask, "sp-api-fba-full-reconcile");
  cronTasks = [
    keywordCollectionTask,
    categoryCollectionTask,
    reviewCollectionTask,
    notificationTask,
    spApiSalesTask,
    spApiInventoryTask,
    spApiReconcileTask
  ];
}

export function startServer(silent = false) {
  if (server) return server;
  // 运行时修剪：队列表/任务日志/心跳表的行数直接影响切菜单时的聚合查询耗时。
  // 挂在 startServer（而非 startCron）——桌面端以 ENABLE_CRON=false 起 API，
  // 挂在 cron 里会让桌面环境永远不修剪。
  if (!stopPruner) {
    stopPruner = startRuntimePruner(storeHandle.db, (message) => console.log(message));
  }
  startCron();
  if (process.env.RUN_WORKER === "true") {
    workerStarted = true;
    startWorker(store, {
      handleSignals: false,
      onJobCompleted: (job) => {
        startRecoveryForJob(job.id);
      },
    }).catch((err) => {
      console.error("[Worker] Failed to start background worker thread:", err);
    });
  }
  server = createApiApp(store, {
    agentRuntime,
    // One-time first-run admin token: either explicit key works, so a Docker
    // deployment documented with AMAZON_MONITOR_SETUP_TOKEN is not a no-op.
    setupToken: process.env.DESKTOP_SETUP_TOKEN ?? process.env.AMAZON_MONITOR_SETUP_TOKEN,
    bootId,
    schemaVersion: SCHEMA_VERSION,
  }).listen(port, host, () => {
    if (!silent) {
      const address = server?.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      console.log(`Amazon monitor API listening on http://${host}:${actualPort} (bootId=${bootId})`);
    }
  });
  return server;
}

export async function stopServer(): Promise<void> {
  cronTasks.splice(0).forEach((task) => task.stop());
  stopPruner?.();
  stopPruner = null;
  if (workerStarted) {
    workerStarted = false;
    await stopWorker();
  }
  // The worker closes it too; closeSharedAmazonBrowser is idempotent and this
  // covers the API-only process, which never runs the worker.
  await closeSharedAmazonBrowser().catch(() => undefined);
  const activeServer = server;
  server = null;
  if (activeServer?.listening) {
    await new Promise<void>((resolve) => activeServer.close(() => resolve()));
  }
  if (storeClosed) return;
  try {
    storeHandle.checkpoint();
  } catch (error) {
    console.error("[API] Database checkpoint failed during shutdown:", error);
  } finally {
    storeHandle.close();
    storeClosed = true;
  }
}

function installSignalHandlers(): void {
  // The desktop parent owns utility-process shutdown. Standalone API runs need
  // their own signal boundary so WAL state and cron timers close cleanly.
  if (process.env.DESKTOP_PROCESS_ROLE === "api") return;
  const shutdown = () => {
    if (shutdownPromise) return;
    shutdownPromise = stopServer().finally(() => process.exit(0));
    void shutdownPromise;
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

if (process.env.DESKTOP_PROCESS_ROLE !== "api") {
  installSignalHandlers();
  startServer();
}
