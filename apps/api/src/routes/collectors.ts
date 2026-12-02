import { spawn, type SpawnOptions } from "node:child_process";
import { kill } from "node:process";
import type { Express, Request, RequestHandler } from "express";
import type { CollectJob, SessionContext } from "@amazon-monitor/shared";
import { selectCompetitorVocTargets } from "../competitor-voc-pipeline.js";
import { ts } from "../log.js";
import { isoDate } from "../pipeline.js";
import type { Store } from "../store.js";
import { amazonBrowserPoolStats } from "../amazon/browser.js";
import { detailCacheStats } from "../amazon/detail-cache-stats.js";
import { pruneOldCollectorScreenshots } from "../collectors/screenshot-retention.js";
import { asyncHandler, optionalNumber, optionalString } from "./http-utils.js";
import {
  collectorRunSchema,
  paginationQuerySchema,
  validateBody,
  validateIdParam,
  validateQuery
} from "./validation.js";

interface CollectorRouteOptions {
  collectLimiter?: RequestHandler;
}

/**
 * Options for the detached worker process.
 *
 * On Windows the worker is launched through cmd.exe (npm is a .cmd shim).
 * Without CREATE_NO_WINDOW - which is what `windowsHide` maps to - that
 * cmd.exe opens a black console window, and because the worker stays
 * detached it keeps that window open for the whole worker lifetime.
 * Every worker restart therefore flashed a console in front of the user.
 */
export function workerSpawnOptions(): SpawnOptions {
  return {
    cwd: process.cwd(),
    detached: true,
    stdio: "ignore",
    shell: true,
    windowsHide: true
  };
}

function requireSessionContext(request: Request): SessionContext {
  const context = (request as Request & { sessionContext?: SessionContext }).sessionContext;
  if (!context) throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  return context;
}

export function registerCollectorRoutes(
  app: Express,
  store: Store,
  options: CollectorRouteOptions = {}
): void {
  const collectGuard: RequestHandler[] = options.collectLimiter ? [options.collectLimiter] : [];

  app.post("/api/collectors/run", ...collectGuard, asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const input = validateBody(collectorRunSchema, request.body ?? {});
    const jobs = queueCollectorJobs(
      store,
      context.organization.id,
      input.taskType,
      input.date ?? isoDate(),
      input.targetId,
      input.forceRefresh
    );
    console.log(
      `[${ts()}] [API] Collector run requested: task_type=${input.taskType}, jobs=${jobs.length}, date=${input.date ?? jobs[0]?.date ?? isoDate()}`
    );
    response.status(202).json(jobs);
  }));

  app.get("/api/collectors/jobs", (request, response) => {
    const context = requireSessionContext(request);
    const query = validateQuery(paginationQuerySchema, request.query);
    response.json(store.listJobs(query.limit ?? 50, query.offset ?? 0, context.organization.id));
  });

  app.get("/api/collectors/jobs/:id", (request, response) => {
    const context = requireSessionContext(request);
    const id = validateIdParam(request.params.id);
    const job = store.getJobStatus(id, context.organization.id);
    if (!job) {
      response.status(404).json({ message: "Collector job not found" });
      return;
    }
    response.json(job);
  });

  app.get("/api/collectors/logs", (request, response) => {
    const context = requireSessionContext(request);
    const query = validateQuery(paginationQuerySchema, request.query);
    response.json(store.listTaskLogs(query.limit ?? 50, query.offset ?? 0, context.organization.id));
  });

  app.get("/api/collectors/logs/page", (request, response) => {
    const context = requireSessionContext(request);
    const query = validateQuery(paginationQuerySchema, request.query);
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;
    response.json({
      logs: store.listTaskLogs(limit, offset, context.organization.id),
      total: store.countTaskLogs(context.organization.id),
      limit,
      offset
    });
  });

  app.get("/api/collectors/freshness", (request, response) => {
    const context = requireSessionContext(request);
    response.json(store.getCollectionFreshness(context.organization.id));
  });

  // Detail pages that are cooling down after repeated failures: the collection
  // analogue of "these pages will be skipped this run".
  app.delete("/api/collectors/detail-retries/:asin", (request, response) => {
    const context = requireSessionContext(request);
    const asin = String(request.params.asin ?? "").trim().toUpperCase();
    const marketplace = optionalString(request.query.marketplace)?.trim();
    if (!/^[A-Z0-9]{10}$/.test(asin)) {
      response.status(400).json({ message: "invalid asin" });
      return;
    }
    if (!marketplace) {
      response.status(400).json({ message: "marketplace is required" });
      return;
    }
    // Idempotent: releasing an ASIN that is not cooling down is a no-op.
    store.clearDetailRetryState(context.organization.id, marketplace, asin);
    response.status(204).end();
  });

  // Detail-page cache counters: how often the process-wide cache saved a page load.
  app.get("/api/collectors/detail-cache", (_request, response) => {
    response.json(detailCacheStats());
  });

  // Browser reuse counters: proves whether the warm pool actually saves launches.
  app.get("/api/collectors/browser-pool", (_request, response) => {
    response.json(amazonBrowserPoolStats());
  });

  // Disk retention: drop diagnostic screenshots older than the window.
  app.post("/api/collectors/screenshots/prune", asyncHandler(async (request, response) => {
    const days = Math.min(3650, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 14)));
    const result = await pruneOldCollectorScreenshots(days);
    response.json({ days, deleted: result.deleted, freedBytes: result.freedBytes });
  }));

  // Retention: drop old execution logs so the queue/history queries stay fast.
  app.post("/api/collectors/task-logs/prune", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(3650, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 90)));
    const deleted = store.pruneTaskLogs(days, context.organization.id);
    response.json({ days, deleted });
  });

  // Recent failures grouped by task type, plus the most repeated error messages.
  app.get("/api/collectors/failure-summary", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(90, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 7)));
    const summary = store.getCollectFailureSummary(days, context.organization.id);
    response.json({ days, byType: summary.byType, topErrors: summary.topErrors, daily: summary.daily });
  });

  // Concrete gap rows (partial/empty) behind the quality card.
  app.get("/api/collectors/bsr-quality-issues", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(90, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 7)));
    const limit = Math.min(50, Math.max(1, Math.floor(optionalNumber(request.query.limit) ?? 20)));
    const startDate = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
    const rows = store.listBsrSnapshotQuality({ orgId: context.organization.id, startDate, limit })
      .filter((row) => row.qualityStatus === "partial" || row.qualityStatus === "empty")
      .map((row) => ({
        snapshotDate: row.snapshotDate,
        sourceType: row.sourceType,
        category: row.category,
        sourceName: row.sourceName,
        qualityStatus: row.qualityStatus,
        issue: row.issue,
        actualCount: row.actualCount,
        expectedCount: row.expectedCount
      }));
    response.json({ days, rows });
  });

  // Keyword coverage: how often a keyword run had to stop before the page plan.
  app.get("/api/collectors/keyword-coverage", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(90, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 7)));
    const summary = store.getKeywordCoverageSummary(days, context.organization.id);
    const partialRate = summary.jobs > 0 ? Math.round((summary.partialJobs / summary.jobs) * 100) : 0;
    response.json({
      days,
      jobs: summary.jobs,
      partialJobs: summary.partialJobs,
      partialRate,
      topKeywords: summary.topKeywords
    });
  });

  // Category BSR quality: ok/partial/empty counts for the recent window.
  app.get("/api/collectors/bsr-quality-summary", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(90, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 7)));
    response.json({ days, ...store.getBsrQualitySummary(days, context.organization.id) });
  });

  // Review collection quality: per-marketplace trigger rate of the critical pass.
  app.get("/api/collectors/review-critical-stats", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(90, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 30)));
    response.json({
      days,
      stats: store.getReviewCriticalPassStats(days, context.organization.id)
    });
  });

  app.get("/api/collectors/detail-retries", (request, response) => {
    const context = requireSessionContext(request);
    const limit = Math.min(100, Math.max(1, Math.floor(optionalNumber(request.query.limit) ?? 20)));
    const coolingDownOnly = String(request.query.coolingDownOnly ?? "") === "true";
    response.json({
      coolingDownOnly,
      limit,
      states: store.listDetailRetryStates({
        orgId: context.organization.id,
        coolingDownOnly,
        limit
      })
    });
  });

  app.get("/api/collectors/queue-stats", (request, response) => {
    const context = requireSessionContext(request);
    response.json(store.getQueueStats(context.organization.id));
  });

  // Measured list/detail phase times per day: the history that shows whether a
  // collector tuning change actually helped.
  app.get("/api/collectors/duration-trend", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(90, Math.max(1, Math.floor(Number(request.query.days) || 7)));
    response.json({
      days,
      points: store.getCollectDurationTrend(days, context.organization.id)
    });
  });

  app.get("/api/collectors/worker-status", (_request, response) => {
    response.json(store.getWorkerStatus());
  });

  // Track last spawned worker so we can kill it before spawning another
  let lastWorkerProcess: ReturnType<typeof spawn> | null = null;

  function killWorkerProcessSync(pid: number): void {
    try {
      kill(pid, "SIGTERM");
    } catch {
      // process may already be dead
    }
  }

  app.post("/api/collectors/worker-restart", asyncHandler(async (_request, response) => {
    // Kill previously spawned worker (if any)
    if (lastWorkerProcess?.pid) {
      try {
        killWorkerProcessSync(lastWorkerProcess.pid);
      } catch {
        // ignore
      }
      lastWorkerProcess = null;
    }

    // Kill existing worker from heartbeat table (if running)
    const status = store.getWorkerStatus();
    if (status.pid && !status.offline) {
      killWorkerProcessSync(status.pid);
    }

    const child = spawn("npm", ["run", "worker"], workerSpawnOptions());
    child.unref();
    lastWorkerProcess = child;
    response.status(202).json({ started: true, pid: child.pid ?? null });
  }));
}

function queueCollectorJobs(
  store: Store,
  organizationId: number,
  taskType: "all" | "keyword" | "category" | "review_voc" | "competitor_voc",
  date: string,
  targetId?: number,
  forceRefresh = false
): CollectJob[] {
  if (taskType === "all") {
    const keywordJobs = store
      .listKeywords({ orgId: organizationId, status: "enabled" })
      .map((keyword) => store.pushJob("keyword", keyword.id, date, organizationId, { forceRefresh }));
    const categoryJobs = store
      .listCategoryMonitors({ orgId: organizationId, status: "enabled" })
      .map((category) => store.pushJob("category", category.id, date, organizationId, { forceRefresh }));
    const reviewVocJobs = listReviewVocTargets(store, organizationId)
      .map((product) => store.pushJob("review_voc", product.id, date, organizationId, { forceRefresh }));
    return [...keywordJobs, ...categoryJobs, ...reviewVocJobs];
  }

  if (targetId !== undefined) {
    assertCollectTargetAvailable(store, organizationId, taskType, targetId);
    return [store.pushJob(taskType, targetId, date, organizationId, { forceRefresh })];
  }

  if (taskType === "keyword") {
    return store
      .listKeywords({ orgId: organizationId, status: "enabled" })
      .map((keyword) => store.pushJob("keyword", keyword.id, date, organizationId, { forceRefresh }));
  }

  if (taskType === "review_voc") {
    return listReviewVocTargets(store, organizationId)
      .map((product) => store.pushJob("review_voc", product.id, date, organizationId, { forceRefresh }));
  }

  if (taskType === "competitor_voc") {
    // Deliberately NOT part of "all": review pages are the most block-sensitive
    // surface, so competitor reviews are queued only on explicit request.
    return selectCompetitorVocTargets(store, organizationId)
      .filter((target): target is { id: number; asin: string; marketplace: string } => typeof target.id === "number")
      .map((target) => store.pushJob("competitor_voc", target.id, date, organizationId, { forceRefresh }));
  }

  return store
    .listCategoryMonitors({ orgId: organizationId, status: "enabled" })
    .map((category) => store.pushJob("category", category.id, date, organizationId, { forceRefresh }));
}

/** Active own products with an ASIN — the only targets review collection supports. */
function listReviewVocTargets(store: Store, organizationId: number) {
  return store
    .listProducts({ orgId: organizationId, status: "active", limit: 1000 })
    .filter((product) => product.asin.trim().length > 0);
}

function assertCollectTargetAvailable(
  store: Store,
  organizationId: number,
  taskType: "keyword" | "category" | "review_voc" | "competitor_voc",
  targetId: number
): void {
  if (taskType === "competitor_voc") {
    const competitor = store.getCompetitor(targetId, organizationId);
    if (!competitor) {
      throw Object.assign(new Error("competitor_voc target not found"), { statusCode: 404 });
    }
    return;
  }
  if (taskType === "review_voc") {
    const product = store.getProduct(targetId);
    if (!product || product.orgId !== organizationId) {
      throw Object.assign(new Error("review_voc target not found"), { statusCode: 404 });
    }
    if (product.status !== "active") {
      throw Object.assign(new Error("review_voc target is not active"), { statusCode: 409 });
    }
    if (!product.asin) {
      throw Object.assign(new Error("review_voc target has no ASIN"), { statusCode: 409 });
    }
    return;
  }
  const target = taskType === "keyword"
    ? store.getKeyword(targetId, organizationId)
    : store.getCategoryMonitor(targetId, organizationId);
  if (!target) {
    throw Object.assign(new Error(`${taskType} target not found`), { statusCode: 404 });
  }
  if (target.status !== "enabled") {
    throw Object.assign(new Error(`${taskType} target is disabled`), { statusCode: 409 });
  }
}
