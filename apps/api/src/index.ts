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
import { openAppStoreHandle } from "./store.js";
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
const defaultDbPath = (() => {
  try {
    return fileURLToPath(new URL("../../../data/amazon-monitor.sqlite", import.meta.url));
  } catch {
    return "data/amazon-monitor.sqlite";
  }
})();

// Set default WEB_DIST_PATH if not provided
if (!process.env.WEB_DIST_PATH) {
  try {
    process.env.WEB_DIST_PATH = fileURLToPath(new URL("../../web/dist", import.meta.url));
  } catch {
    // Fallback for production builds
    process.env.WEB_DIST_PATH = "apps/web/dist";
  }
}

const storeHandle = openAppStoreHandle(process.env.DB_PATH ?? defaultDbPath);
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

function startCron() {
  if (process.env.ENABLE_CRON === "false" || cronTasks.length > 0) return;
  const collectionTask = cron.schedule(
    "0 9 * * *",
    createExclusiveCronRunner("daily-collection", async () => {
      const date = isoDate();
      const keywords = store.listKeywords({ status: "enabled" });
      for (const k of keywords) {
        store.pushJob("keyword", k.id, date, k.orgId);
      }
      const categories = store.listCategoryMonitors({ status: "enabled" });
      for (const c of categories) {
        store.pushJob("category", c.id, date, c.orgId);
      }
      // Review VOC：入队所有有 ASIN 的在售产品；新鲜度 TTL 在执行时跳过，
      // 不会因为每日入队而增加实际页面访问。
      const reviewProducts = store
        .listProducts({ status: "active", limit: 1000 })
        .filter((product) => product.asin.trim().length > 0);
      for (const product of reviewProducts) {
        store.pushJob("review_voc", product.id, date, product.orgId);
      }
    }),
    { timezone: "Asia/Shanghai", name: "daily-collection", noOverlap: true }
  );
  attachCronDiagnostics(collectionTask, "daily-collection");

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
  cronTasks = [collectionTask, notificationTask, spApiSalesTask, spApiInventoryTask, spApiReconcileTask];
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
    setupToken: process.env.DESKTOP_SETUP_TOKEN,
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
    console.error("[API] SQLite checkpoint failed during shutdown:", error);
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
