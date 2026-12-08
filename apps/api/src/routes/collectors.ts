import { spawn, type SpawnOptions } from "node:child_process";
import { kill } from "node:process";
import type { Express, Request, RequestHandler } from "express";
import type { CollectJob, CollectionFreshness, QueueStats, SessionContext, WorkerStatus } from "@amazon-monitor/shared";
import { selectCompetitorVocTargets } from "../competitor-voc-pipeline.js";
import { getCollectionBreakerStates } from "../collect-breaker.js";
import { ts } from "../log.js";
import { isoDate } from "../pipeline.js";
import { getReviewCollectionBreakerState } from "../review-voc-pipeline.js";
import type { Store } from "../store.js";
import { extractCollectFailureDiagnostics } from "../store/operational-store.js";
import { extractWorkerRuntimeMetrics } from "../store/worker-store.js";
import { amazonBrowserPoolStats } from "../amazon/browser.js";
import { ProxyPool } from "../amazon/proxy-pool.js";
import { detailCacheStats } from "../amazon/detail-cache-stats.js";
import { DETAIL_PAGE_BUDGET_MS, LIST_PAGE_BUDGET_MS, SCROLL_PASS_BUDGET_MS } from "../amazon/deadline.js";
import { detailFailureLimit } from "../amazon/detail-failure-breaker.js";
import { marketplaceFidelityMode } from "../amazon/marketplace-fidelity.js";
import { getCollectorPacerDiagnostics } from "../amazon/request-pacer.js";
import {
  adsPressureThresholdPoints,
  bestSellerDetailTopN,
  bestSellerExtraPages,
  bestSellerMinScrollPasses,
  bestSellerPageSize,
  bestSellerScrollDelayMs,
  bestSellerScrollPasses,
  bestSellerStablePasses,
  bestSellerViewportHeight,
  bestSellerViewportWidth,
  bestSellerPromoDetailTopN,
  blockCategoryResources,
  blockHeavyResources,
  brandConcentrationThresholdPoints,
  browserIdleCloseMs,
  browserMaxAgeMs,
  browserMaxUses,
  browserReuseEnabled,
  collectBlockCooldownMs,
  collectBreakerPauseMs,
  collectBreakerThreshold,
  detailCacheMaxItems,
  detailConcurrency,
  detailRetryCooldownHours,
  detailRetryFailureThreshold,
  detailSettleMs,
  detailTimeoutMs,
  detailWaitUntil,
  maxDetailProducts,
  opportunityMinProducts,
  opportunityRatingFloor,
  pageDelayMs,
  proxyCooldownMs,
  proxyDynamicTtlMs,
  proxyFailClosed,
  queueStuckMinutes,
  retentionIntervalHours,
  retentionLogDays,
  retentionScreenshotDays,
  retryJitterRatio,
  reviewBlockPenaltyMs,
  reviewBlockedCooldownMs,
  reviewBreakerPauseMs,
  reviewBreakerThreshold,
  reviewCollectionConcurrency,
  reviewCriticalNegativeThreshold,
  reviewCriticalPages,
  reviewJitterMs,
  reviewPageDelayMs,
  reviewMaxPages,
  reviewMinRequestIntervalMs,
  reviewRetryCount,
  reviewRetryDelayMs,
  reviewSyncTtlHours,
  reviewTimeoutMs,
  reviewTopPassPages,
  reviewTopStarPages,
  reviewTopStarPositiveShareThreshold,
  reviewTopPassSampleThreshold,
  waitForNetworkIdle,
  searchExpectedCards,
  searchRetryCount,
  searchRetryDelayMs,
  searchScrollDelayMs,
  searchScrollPasses,
  searchStablePasses,
  timeoutMs
} from "../amazon/config.js";
import { pruneOldCollectorScreenshots } from "../collectors/screenshot-retention.js";
import { workerSettings } from "../worker-settings.js";
import { restartWorkerInProcess } from "../worker.js";
import { sortKeywordsByPriority } from "../services/keyword-priority.js";
import { asyncHandler, optionalNumber, optionalString } from "./http-utils.js";
import {
  collectorRunSchema,
  collectorJobsQuerySchema,
  paginationQuerySchema,
  resolveCollectionDate,
  validateBody,
  validateIdParam,
  validateQuery
} from "./validation.js";

interface CollectorRouteOptions {
  collectLimiter?: RequestHandler;
}

function summarizeQueueTotals(rows: ReturnType<Store["getQueueSummary"]>) {
  return rows.reduce(
    (totals, row) => ({
      pending: totals.pending + row.pending,
      processing: totals.processing + row.processing,
      failed: totals.failed + row.failed
    }),
    { pending: 0, processing: 0, failed: 0 }
  );
}

function collectLocalBreakerStates() {
  const breakers = [...getCollectionBreakerStates()];
  const reviewBreaker = getReviewCollectionBreakerState();
  if (reviewBreaker) {
    breakers.push(reviewBreaker);
  }
  return breakers;
}

function resolveCollectorRuntimeSnapshot(store: Store) {
  if (process.env.RUN_WORKER !== "true") {
    const workerStatus = store.getWorkerStatus();
    const snapshot = !workerStatus.offline ? extractWorkerRuntimeMetrics(workerStatus) : null;
    if (snapshot) {
      return {
        source: "worker_heartbeat" as const,
        snapshotAt: snapshot.capturedAt,
        browserPool: snapshot.browserPool,
        proxy: snapshot.proxyPool,
        pacers: snapshot.pacers,
        breakers: snapshot.breakers,
        detailCache: snapshot.detailCache
      };
    }
  }
  return {
    source: "local" as const,
    snapshotAt: null as string | null,
    browserPool: amazonBrowserPoolStats(),
    proxy: ProxyPool.getInstance().getDiagnostics(),
    pacers: getCollectorPacerDiagnostics(),
    breakers: collectLocalBreakerStates(),
    detailCache: detailCacheStats()
  };
}

/**
 * Short TTL in-process cache for the three endpoints the web shell polls on
 * every view switch (`freshness`, `queue-stats`, `worker-status`).
 *
 * The queries behind them are cheap aggregates (≈0.1–1 ms measured), but the
 * shell hits all three on each tab click while the underlying data only moves
 * when a collection run writes rows. A 3 s TTL keeps repeats off SQLite and,
 * more importantly, keeps a slow query out of the request path during a
 * collection run. Cached values are read-only snapshots: handlers must not
 * mutate them. Writes that must be visible immediately call
 * `resetCollectorPollCaches()`.
 */
const SHELL_POLL_CACHE_TTL_MS = 3_000;

interface ShellPollCacheEntry<T> {
  storedAt: number;
  value: T;
}

interface ShellPollCache<T> {
  read(key: string, load: () => T): T;
  clear(): void;
}

/**
 * Resetters are kept per route registration (i.e. per Express app) so an app
 * never serves another app's cached rows — important for the in-memory DBs the
 * API tests build one per case.
 */
const shellPollCacheResetters = new Set<() => void>();

/** Drop the shell poll caches (tests and any write path that must show at once). */
export function resetCollectorPollCaches(): void {
  for (const reset of shellPollCacheResetters) reset();
}

function createShellPollCache<T>(ttlMs = SHELL_POLL_CACHE_TTL_MS): ShellPollCache<T> {
  const entries = new Map<string, ShellPollCacheEntry<T>>();
  const cache: ShellPollCache<T> = {
    read(key, load) {
      const startedAt = Date.now();
      const hit = entries.get(key);
      if (hit && startedAt - hit.storedAt < ttlMs) return hit.value;
      const value = load();
      entries.set(key, { storedAt: startedAt, value });
      return value;
    },
    clear() {
      entries.clear();
    }
  };
  shellPollCacheResetters.add(cache.clear);
  return cache;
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
  const freshnessPollCache = createShellPollCache<CollectionFreshness[]>();
  const queueStatsPollCache = createShellPollCache<QueueStats>();
  const workerStatusPollCache = createShellPollCache<WorkerStatus>();

  app.post("/api/collectors/run", ...collectGuard, asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const input = validateBody(collectorRunSchema, request.body ?? {});
    const date = resolveCollectionDate(input.date, input.confirmHistoricalDate);
    const jobs = queueCollectorJobs(
      store,
      context.organization.id,
      input.taskType,
      date,
      input.targetId,
      input.forceRefresh
    );
    console.log(
      `[${ts()}] [API] Collector run requested: task_type=${input.taskType}, jobs=${jobs.length}, date=${input.date ?? jobs[0]?.date ?? isoDate()}`
    );
    // New pending jobs must show up on the very next shell poll.
    resetCollectorPollCaches();
    response.status(202).json(jobs);
  }));

  app.get("/api/collectors/jobs", (request, response) => {
    const context = requireSessionContext(request);
    const query = validateQuery(paginationQuerySchema, request.query);
    response.json(store.listJobs(query.limit ?? 50, query.offset ?? 0, context.organization.id));
  });

  app.get("/api/collectors/jobs/page", (request, response) => {
    const context = requireSessionContext(request);
    const query = validateQuery(collectorJobsQuerySchema, request.query);
    response.json(store.listJobsPage({
      orgId: context.organization.id,
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
      status: query.status,
      taskType: query.taskType,
      query: query.query,
      sort: query.sort,
      includeTargets: query.include === "targets"
    }));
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

  app.post("/api/collectors/jobs/:id/cancel", asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const id = validateIdParam(request.params.id);
    const current = store.getJobStatus(id, context.organization.id);
    if (!current) {
      response.status(404).json({ message: "Collector job not found" });
      return;
    }
    if (current.status === "completed" || current.status === "failed") {
      response.status(409).json({ message: "Only pending or processing jobs can be cancelled" });
      return;
    }
    const job = store.cancelJob(id, context.organization.id);
    resetCollectorPollCaches();
    response.json({ job, message: current.status === "processing"
      ? "取消已生效，Worker 将在租约检查时发现取消并停止提交"
      : "待处理任务已取消" });
  }));

  app.post("/api/collectors/jobs/:id/retry", asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const id = validateIdParam(request.params.id);
    const current = store.getJobStatus(id, context.organization.id);
    if (!current) {
      response.status(404).json({ message: "Collector job not found" });
      return;
    }
    const job = store.retryJob(id, context.organization.id);
    if (!job) {
      response.status(409).json({ message: "Only failed or cancelled jobs can be retried" });
      return;
    }
    resetCollectorPollCaches();
    response.status(202).json({ job, message: "已创建新的重试任务，原任务记录保持不变" });
  }));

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
    const orgId = context.organization.id;
    response.json(
      freshnessPollCache.read(`org:${orgId}`, () => store.getCollectionFreshness(orgId)),
    );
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

  // Detail-page cache counters: reads worker heartbeat snapshot when worker runs detached.
  app.get("/api/collectors/detail-cache", (_request, response) => {
    response.json(resolveCollectorRuntimeSnapshot(store).detailCache);
  });

  // Browser reuse counters, proxy pool diagnostics, circuit breakers and request pacers.
  app.get("/api/collectors/browser-pool", (_request, response) => {
    const runtime = resolveCollectorRuntimeSnapshot(store);
    response.json({
      ...runtime.browserPool,
      proxy: runtime.proxy,
      breakers: runtime.breakers,
      pacers: runtime.pacers,
      source: runtime.source,
      snapshotAt: runtime.snapshotAt
    });
  });

  // Disk retention: drop diagnostic screenshots older than the window.
  app.post("/api/collectors/screenshots/prune", asyncHandler(async (request, response) => {
    const days = Math.min(3650, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 14)));
    const result = await pruneOldCollectorScreenshots(days);
    response.json({ days, deleted: result.deleted, freedBytes: result.freedBytes });
  }));

  // One-shot overview: the same numbers the dashboard header shows, in one call.
  app.get("/api/collectors/overview", (request, response) => {
    const context = requireSessionContext(request);
    const orgId = context.organization.id;
    const queueRows = store.getQueueSummary(orgId);
    const pending = queueRows.reduce((sum, row) => sum + row.pending, 0);
    const processing = queueRows.reduce((sum, row) => sum + row.processing, 0);
    const failed = queueRows.reduce((sum, row) => sum + row.failed, 0);
    const oldestValues = queueRows
      .map((row) => row.oldestPendingMinutes)
      .filter((value): value is number => typeof value === "number");
    const oldestPendingMinutes = oldestValues.length > 0 ? Math.max(...oldestValues) : null;

    const throughputRows = store.getCollectionThroughput(7, orgId);
    const jobs = throughputRows.reduce((sum, row) => sum + row.jobs, 0);
    const failures = throughputRows.reduce((sum, row) => sum + row.failures, 0);
    const failureRate = jobs > 0 ? Math.round((failures / jobs) * 100) : 0;

    const quality = store.getBsrQualitySummary(7, orgId);
    const okRate = quality.total > 0 ? Math.round((quality.ok / quality.total) * 100) : 100;

    const coverage = store.getKeywordCoverageSummary(7, orgId);
    const partialRate = coverage.jobs > 0 ? Math.round((coverage.partialJobs / coverage.jobs) * 100) : 0;

    const cache = resolveCollectorRuntimeSnapshot(store).detailCache;
    const cacheReads = cache.hits + cache.misses;
    const hitRate = cacheReads > 0 ? Math.round((cache.hits / cacheReads) * 100) : 100;

    const serpRows = store.getKeywordSerpCoverage(7, orgId);
    const lowRows = serpRows.filter((row) => row.coverageRate < 75);
    const lowDatesByKeyword = new Map<string, Set<string>>();
    for (const row of lowRows) {
      const dates = lowDatesByKeyword.get(row.keyword) ?? new Set<string>();
      dates.add(row.date);
      lowDatesByKeyword.set(row.keyword, dates);
    }
    const repeatedKeywords = [...lowDatesByKeyword.values()].filter((dates) => dates.size >= 2).length;

    response.setHeader("Cache-Control", "private, max-age=10, stale-while-revalidate=20");
    response.json({
      generatedAt: new Date().toISOString(),
      queue: { pending, processing, failed, oldestPendingMinutes },
      throughput: { jobs, failures, failureRate },
      bsrQuality: { ok: quality.ok, partial: quality.partial, empty: quality.empty, total: quality.total, okRate },
      keywordCoverage: { jobs: coverage.jobs, partialJobs: coverage.partialJobs, partialRate },
      detailCache: { hits: cache.hits, misses: cache.misses, hitRate },
      serpCoverage: { lowKeywordDays: lowRows.length, repeatedKeywords }
    });
  });

  // Derived operational alerts: things an operator should look at right now.
  app.get("/api/collectors/alerts", (request, response) => {
    const context = requireSessionContext(request);
    const orgId = context.organization.id;
    const includeReadouts = request.query.include === "readouts";
    const alerts: Array<{
      code: string;
      severity: "warning" | "info";
      title: string;
      detail: string;
    }> = [];

    const queue = store.getQueueSummary(orgId);
    const totals = summarizeQueueTotals(queue);
    const { pending, processing } = totals;
    const oldest = queue.reduce((max, row) => Math.max(max, row.oldestPendingMinutes ?? 0), 0);
    const stuckThreshold = queueStuckMinutes();
    if (oldest >= stuckThreshold && pending + processing > 0) {
      alerts.push({
        code: "queue_stuck",
        severity: "warning",
        title: `队列最久等待 ${oldest} 分钟`,
        detail: `pending ${pending} / processing ${processing}，检查 Worker 是否在线或任务是否卡在浏览器启动`
      });
    }

    const failures = store.getCollectFailureSummary(7, orgId);
    const jobs = failures.byType.reduce((sum, row) => sum + row.totalJobs, 0);
    const failed = failures.byType.reduce((sum, row) => sum + row.failedJobs, 0);
    const failureRate = jobs > 0 ? Math.round((failed / jobs) * 100) : 0;
    if (jobs >= 5 && failureRate >= 30) {
      alerts.push({
        code: "failure_rate",
        severity: "warning",
        title: `近 7 天失败率 ${failureRate}%`,
        detail: `${failed}/${jobs} 个任务失败，优先查看失败分布里的高频错误`
      });
    }

    const quality = store.getBsrQualitySummary(7, orgId);
    const okRate = quality.total > 0 ? Math.round((quality.ok / quality.total) * 100) : 100;
    if (quality.total > 0 && okRate < 80) {
      alerts.push({
        code: "bsr_quality",
        severity: "warning",
        title: `类目采集 ok 率 ${okRate}%`,
        detail: `partial ${quality.partial} / empty ${quality.empty}（共 ${quality.total}），查看类目采集缺口`
      });
    }

    const coverage = store.getKeywordCoverageSummary(7, orgId);
    const partialRate = coverage.jobs > 0 ? Math.round((coverage.partialJobs / coverage.jobs) * 100) : 0;
    if (coverage.jobs >= 3 && partialRate >= 25) {
      alerts.push({
        code: "keyword_partial",
        severity: "warning",
        title: `关键词 partial 率 ${partialRate}%`,
        detail: `${coverage.partialJobs}/${coverage.jobs} 个任务提前结束，可调整时间预算或减少深翻页`
      });
    }

    const runtime = resolveCollectorRuntimeSnapshot(store);
    const cache = runtime.detailCache;
    const cacheReads = cache.hits + cache.misses;
    const hitRate = cacheReads > 0 ? Math.round((cache.hits / cacheReads) * 100) : 100;
    if (cacheReads >= 10 && hitRate < 20) {
      alerts.push({
        code: "detail_cache_low",
        severity: "info",
        title: `详情缓存命中率 ${hitRate}%`,
        detail: `命中 ${cache.hits} / 加载 ${cache.misses}，检查缓存键（日期/配送范围）是否频繁变化`
      });
    }

    const proxyExhausted =
      runtime.proxy.exhaustedEvents > 0 ||
      (runtime.proxy.configuredStaticProxies > 0 &&
        runtime.proxy.activeStaticProxies === 0 &&
        !runtime.proxy.dynamicApiConfigured);
    if (proxyExhausted) {
      alerts.push({
        code: "proxy_exhausted",
        severity: "warning",
        title: `代理池可用节点耗尽（已发生 ${runtime.proxy.exhaustedEvents} 次）`,
        detail: `静态代理可用 ${runtime.proxy.activeStaticProxies}/${runtime.proxy.configuredStaticProxies}，动态 API ${runtime.proxy.dynamicApiConfigured ? "已启用" : "未配置"}，failClosed=${runtime.proxy.failClosed}`
      });
    }

    const openBreakers = runtime.breakers.filter((item) => item.pausedForMs > 0);
    if (openBreakers.length > 0) {
      const summary = openBreakers
        .map((item) => `${item.taskType}@${item.marketplace}（剩余 ${Math.ceil(item.pausedForMs / 60_000)}m）`)
        .join("、");
      alerts.push({
        code: "breaker_open",
        severity: "warning",
        title: `${openBreakers.length} 条采集熔断器已触发`,
        detail: `暂停中：${summary}，避免在封锁窗口内继续请求 Amazon`
      });
    }

    const reviewPasses = store.getReviewCriticalPassStats(30, orgId);
    const reviewJobs = reviewPasses.reduce((sum, row) => sum + row.jobCount, 0);
    const starJobs = reviewPasses.reduce((sum, row) => sum + (row.topStarJobCount ?? 0), 0);
    const starRate = reviewJobs > 0 ? Math.round((starJobs / reviewJobs) * 100) : 0;
    if (reviewJobs >= 5 && starRate >= 25) {
      alerts.push({
        code: "top_star_frequent",
        severity: "info",
        title: `五星补采触发率 ${starRate}%`,
        detail: `${starJobs}/${reviewJobs} 次评论采集触发了五星补采，说明近期样本差评集中，建议查看差评主题`
      });
    }

    const serpRows = store.getKeywordSerpCoverage(7, orgId);
    const lowDatesByKeyword = new Map<string, Set<string>>();
    for (const row of serpRows) {
      if (row.coverageRate >= 75) continue;
      const dates = lowDatesByKeyword.get(row.keyword) ?? new Set<string>();
      dates.add(row.date);
      lowDatesByKeyword.set(row.keyword, dates);
    }
    const repeatedThin = [...lowDatesByKeyword.entries()]
      .filter(([, dates]) => dates.size >= 2)
      .map(([keyword, dates]) => ({ keyword, days: dates.size }))
      .sort((left, right) => right.days - left.days);
    if (repeatedThin.length > 0) {
      const top = repeatedThin
        .slice(0, 3)
        .map((entry) => `${entry.keyword}（${entry.days} 天）`)
        .join("、");
      alerts.push({
        code: "keyword_render_gap",
        severity: "warning",
        title: `${repeatedThin.length} 个关键词反复低渲染`,
        detail: `近 7 天覆盖率 <75% 至少 2 天：${top}，检查折叠/懒加载或翻页时机`
      });
    }

    if (retentionIntervalHours() === 0) {
      alerts.push({
        code: "retention_disabled",
        severity: "info",
        title: "自动清理已关闭",
        detail: "AMAZON_RETENTION_INTERVAL_HOURS=0，执行日志与诊断截图不会自动回收"
      });
    }

    alerts.sort((left, right) => (left.severity === right.severity ? 0 : left.severity === "warning" ? -1 : 1));
    response.setHeader("Cache-Control", includeReadouts ? "private, no-store" : "private, max-age=10, stale-while-revalidate=20");
    response.json({
      alerts,
      generatedAt: new Date().toISOString(),
      ...(includeReadouts ? {
        readouts: {
          queueSummary: { rows: queue, totals },
          failureSummary: { days: 7, ...failures },
          bsrQuality: { days: 7, ...quality },
          keywordCoverage: { days: 7, ...coverage, partialRate },
          detailCache: cache,
          reviewCriticalStats: { days: 30, stats: reviewPasses },
          keywordSerpCoverage: { days: 7, rows: serpRows, lowCoverage: serpRows.filter((row) => row.coverageRate < 75) }
        }
      } : {})
    });
  });

  // Effective runtime limits: verifies which env knobs the process really loaded.
  app.get("/api/collectors/limits", (request, response) => {
    const payload = {
      search: {
        timeoutMs: timeoutMs(),
        retryCount: searchRetryCount(),
        retryDelayMs: searchRetryDelayMs(),
        expectedCards: searchExpectedCards(),
        scrollPasses: searchScrollPasses(),
        stablePasses: searchStablePasses(),
        scrollDelayMs: searchScrollDelayMs(),
        pageDelayMs: pageDelayMs()
      },
      detail: {
        timeoutMs: detailTimeoutMs(),
        concurrency: detailConcurrency(),
        maxProducts: maxDetailProducts(),
        cacheMaxItems: detailCacheMaxItems(),
        bestSellerTopN: bestSellerDetailTopN(),
        bestSellerPromoTopN: bestSellerPromoDetailTopN(),
        retryFailureThreshold: detailRetryFailureThreshold(),
        retryCooldownHours: detailRetryCooldownHours(),
        detailFailureLimit: detailFailureLimit(),
        waitUntil: detailWaitUntil(),
        settleMs: detailSettleMs()
      },
      category: {
        pageSize: bestSellerPageSize(),
        extraPages: bestSellerExtraPages(),
        scrollPasses: bestSellerScrollPasses(),
        minScrollPasses: bestSellerMinScrollPasses(),
        stablePasses: bestSellerStablePasses(),
        scrollDelayMs: bestSellerScrollDelayMs(),
        viewport: { width: bestSellerViewportWidth(), height: bestSellerViewportHeight() }
      },
      browser: {
        reuseEnabled: browserReuseEnabled(),
        idleCloseMs: browserIdleCloseMs(),
        maxUses: browserMaxUses(),
        maxAgeMs: browserMaxAgeMs(),
        blockHeavyResources: blockHeavyResources(),
        blockCategoryResources: blockCategoryResources(),
        waitForNetworkIdle: waitForNetworkIdle(),
        marketplaceFidelityMode: marketplaceFidelityMode(),
        proxyFailClosed: proxyFailClosed(),
        proxyCooldownMs: proxyCooldownMs(),
        proxyDynamicTtlMs: proxyDynamicTtlMs()
      },
      review: {
        maxPages: reviewMaxPages(),
        criticalPages: reviewCriticalPages(),
        topPassPages: reviewTopPassPages(),
        topStarPages: reviewTopStarPages(),
        topStarPositiveShare: reviewTopStarPositiveShareThreshold(),
        collectionConcurrency: reviewCollectionConcurrency(),
        minRequestIntervalMs: reviewMinRequestIntervalMs(),
        jitterMs: reviewJitterMs(),
        syncTtlHours: reviewSyncTtlHours(),
        blockedCooldownMs: reviewBlockedCooldownMs(),
        criticalNegativeThreshold: reviewCriticalNegativeThreshold(),
        topPassSampleThreshold: reviewTopPassSampleThreshold(),
        timeoutMs: reviewTimeoutMs(),
        retryCount: reviewRetryCount(),
        retryDelayMs: reviewRetryDelayMs(),
        pageDelayMs: reviewPageDelayMs(),
        breakerPauseMs: reviewBreakerPauseMs(),
        reviewBreakerThreshold: reviewBreakerThreshold(),
        blockPenaltyMs: reviewBlockPenaltyMs()
      },
      worker: (() => {
        const settings = workerSettings();
        return {
          concurrency: settings.concurrency,
          pollIntervalMs: settings.pollIntervalMs,
          heartbeatIntervalMs: settings.heartbeatIntervalMs,
          reaperIntervalMs: settings.reaperIntervalMs,
          leaseDurationMs: settings.leaseDurationMs,
          jobTimeoutMs: settings.jobTimeoutMs,
          drainTimeoutMs: settings.drainTimeoutMs,
          maxRetries: settings.maxRetries,
          verboseLog: settings.verboseLog
        };
      })(),
      budgets: {
        listPageMs: LIST_PAGE_BUDGET_MS,
        detailPageMs: DETAIL_PAGE_BUDGET_MS,
        scrollPassMs: SCROLL_PASS_BUDGET_MS
      },
      retention: {
        logDays: retentionLogDays(),
        screenshotDays: retentionScreenshotDays(),
        intervalHours: retentionIntervalHours()
      },
      thresholds: {
        adsPressurePoints: adsPressureThresholdPoints(),
        brandConcentrationPoints: brandConcentrationThresholdPoints(),
        opportunityRatingFloor: opportunityRatingFloor(),
        opportunityMinProducts: opportunityMinProducts(),
        queueStuckMinutes: queueStuckMinutes(),
        collectBreakerThreshold: collectBreakerThreshold(),
        collectBreakerPauseMs: collectBreakerPauseMs(),
        collectBlockCooldownMs: collectBlockCooldownMs(),
        retryJitterRatio: retryJitterRatio()
      }
    };
    const requestedGroups = optionalString(request.query.groups)
      ?.split(",")
      .map((group) => group.trim())
      .filter((group) => group.length > 0);
    const selected = requestedGroups && requestedGroups.length > 0
      ? Object.fromEntries(
          Object.entries(payload).filter(([group]) => requestedGroups.includes(group))
        )
      : payload;
    response.json(selected);
  });

  // Queue depth per task type: pacing signal for the dashboard header.
  app.get("/api/collectors/queue-summary", (request, response) => {
    const context = requireSessionContext(request);
    const rows = store.getQueueSummary(context.organization.id);
    const totals = summarizeQueueTotals(rows);
    response.setHeader("Cache-Control", "private, max-age=5, stale-while-revalidate=10");
    response.json({ rows, totals });
  });

  // SERP render coverage: cards actually captured per keyword/day vs 16/page.
  app.get("/api/collectors/keyword-serp-coverage", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(90, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 7)));
    const rows = store.getKeywordSerpCoverage(days, context.organization.id);
    const lowCoverage = rows.filter((row) => row.coverageRate < 75);
    response.setHeader("Cache-Control", "private, max-age=20, stale-while-revalidate=40");
    response.json({ days, rows, lowCoverage });
  });

  // Throughput: jobs / pages / cards per day and task type, straight from the log.
  app.get("/api/collectors/throughput", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(90, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 7)));
    response.setHeader("Cache-Control", "private, max-age=20, stale-while-revalidate=40");
    const rows = store.getCollectionThroughput(days, context.organization.id);
    const byMarketplace = new Map<string, { marketplace: string; jobs: number; failures: number }>();
    for (const row of rows) {
      const key = row.marketplace || "unknown";
      const entry = byMarketplace.get(key) ?? { marketplace: row.marketplace || "unknown", jobs: 0, failures: 0 };
      entry.jobs += row.jobs;
      entry.failures += row.failures;
      byMarketplace.set(key, entry);
    }
    response.json({
      days,
      rows,
      byMarketplace: [...byMarketplace.values()].sort((left, right) => right.jobs - left.jobs)
    });
  });

  // Retention: drop old execution logs so the queue/history queries stay fast.
  app.post("/api/collectors/task-logs/prune", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(3650, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 90)));
    const deleted = store.pruneTaskLogs(days, context.organization.id);
    response.json({ days, deleted });
  });

  // Recent failures grouped by task type, error category, marketplace, and messages.
  app.get("/api/collectors/failure-summary", (request, response) => {
    const context = requireSessionContext(request);
    const days = Math.min(90, Math.max(1, Math.floor(optionalNumber(request.query.days) ?? 7)));
    const summary = store.getCollectFailureSummary(days, context.organization.id);
    const { byErrorCategory, byMarketplace } = extractCollectFailureDiagnostics(summary);
    response.json({
      days,
      byType: summary.byType,
      topErrors: summary.topErrors,
      daily: summary.daily,
      byErrorCategory,
      byMarketplace
    });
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
    const orgId = context.organization.id;
    response.json(
      queueStatsPollCache.read(`org:${orgId}`, () => store.getQueueStats(orgId)),
    );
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
    // One worker serves the whole database, so this status is not per-organization.
    response.json(workerStatusPollCache.read("global", () => store.getWorkerStatus()));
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
    if (process.env.RUN_WORKER === "true") {
      // Embedded mode shares the API PID. Killing the heartbeat PID would stop
      // the API itself, so restart the worker lifecycle inside this process.
      const restarted = await restartWorkerInProcess(store);
      resetCollectorPollCaches();
      response.status(202).json({
        started: true,
        pid: process.pid,
        mode: "in_process",
        workerId: restarted.workerId,
        interruptedJobIds: restarted.interruptedJobIds
      });
      return;
    }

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
    // The restart outcome is what the topbar polls for; don't serve a stale beat.
    resetCollectorPollCaches();
    response.status(202).json({ started: true, pid: child.pid ?? null, mode: "detached" });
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
    const keywords = sortKeywordsByPriority(store.listKeywords({ orgId: organizationId, status: "enabled" }));
    const keywordJobs = store.pushJobs("keyword", keywords, date, { forceRefresh });
    const categories = store.listCategoryMonitors({ orgId: organizationId, status: "enabled" });
    const categoryJobs = store.pushJobs("category", categories, date, { forceRefresh });
    const reviewVocJobs = store.pushJobs("review_voc", store.listReviewCollectionTargets(organizationId), date, { forceRefresh });
    return [...keywordJobs, ...categoryJobs, ...reviewVocJobs];
  }

  if (targetId !== undefined) {
    assertCollectTargetAvailable(store, organizationId, taskType, targetId);
    return [store.pushJob(taskType, targetId, date, organizationId, { forceRefresh })];
  }

  if (taskType === "keyword") {
    const keywords = sortKeywordsByPriority(store.listKeywords({ orgId: organizationId, status: "enabled" }));
    return store.pushJobs(taskType, keywords, date, { forceRefresh });
  }

  if (taskType === "review_voc") {
    return store.pushJobs(taskType, store.listReviewCollectionTargets(organizationId), date, { forceRefresh });
  }

  if (taskType === "competitor_voc") {
    // Deliberately NOT part of "all": review pages are the most block-sensitive
    // surface, so competitor reviews are queued only on explicit request.
    const targets = selectCompetitorVocTargets(store, organizationId)
      .filter((target): target is { id: number; asin: string; marketplace: string } => typeof target.id === "number")
      .map((target) => ({ id: target.id, orgId: organizationId }));
    return store.pushJobs(taskType, targets, date, { forceRefresh });
  }

  const categories = store.listCategoryMonitors({ orgId: organizationId, status: "enabled" });
  return store.pushJobs(taskType, categories, date, { forceRefresh });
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
