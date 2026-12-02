import type {
  CategoryMonitor,
  CollectDurationTrendPoint,
  CollectJob,
  CollectTaskLog,
  CollectionFreshness,
  KeywordMonitor,
  OwnedProductListItem,
  WorkerStatus
} from "@amazon-monitor/shared";

export const collectorTaskTypeLabels: Record<CollectJob["taskType"], string> = {
  keyword: "关键词",
  category: "类目榜单",
  data_source_sync: "数据源同步",
  review_voc: "Review VOC",
  competitor_voc: "竞品评论"
};

export const collectorJobStatusLabels: Record<CollectJob["status"], string> = {
  pending: "等待中",
  processing: "采集中",
  completed: "已完成",
  failed: "失败"
};

export const COLLECTOR_MAX_QUEUE_RETRIES = 3;

const TERMINAL_REVIEW_FAILURE =
  /product \d+ not found|review_voc target not found|no ASIN|has no ASIN|review collection is impossible|target is not active|target has no ASIN|target is disabled/i;

const RETRYABLE_REVIEW_FAILURE =
  /Amazon blocked review collection|cooling down|paused after repeated blocks|retry in|temporary error page|Something went wrong|no-review-cards|Timeout .*review|net::ERR_|ECONNRESET|ETIMEDOUT|socket hang up|Client network socket disconnected|lease|租约/i;

export interface CollectorJobTarget {
  label: string;
  detail: string;
}

export interface CollectorReviewEvidence {
  target: CollectorJobTarget;
  pages: string;
  duration: string;
  failure: string;
  retry: string;
  retryable: boolean | null;
}

export function formatCollectorDuration(startedAt: string | null, completedAt: string | null, now = Date.now()): string {
  if (!startedAt) return "-";
  const startMs = new Date(startedAt).getTime();
  const endMs = completedAt ? new Date(completedAt).getTime() : now;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return "-";
  return formatElapsedMs(Math.max(0, endMs - startMs));
}

export function formatElapsedMs(value: number | null): string {
  if (value === null) return "从未上报";
  if (value < 1_000) return `${Math.round(value)}ms`;
  if (value < 60_000) return `${Math.round(value / 1_000)} 秒`;
  if (value < 3_600_000) return `${Math.floor(value / 60_000)} 分钟`;
  return `${Math.floor(value / 3_600_000)} 小时`;
}

export function collectionFreshnessState(item: CollectionFreshness): {
  label: string;
  detail: string;
  tone: "healthy" | "warning" | "danger" | "neutral";
} {
  if (!item.lastStartedAt) {
    return { label: "未采集", detail: "请先发起一次采集", tone: "neutral" };
  }
  if (item.lastStatus === "failed") {
    return { label: "最近失败", detail: `${item.failedJobs} 个失败任务`, tone: "danger" };
  }
  if (item.lastStatus === "pending" || item.lastStatus === "processing") {
    return { label: "正在更新", detail: "数据刷新进行中", tone: "warning" };
  }
  if (!item.lastCompletedAt) {
    return { label: "等待完成", detail: "尚无成功快照", tone: "warning" };
  }

  const ageMs = Math.max(0, Date.now() - new Date(item.lastCompletedAt).getTime());
  if (ageMs <= 24 * 3_600_000) {
    return { label: "新鲜", detail: `${formatElapsedMs(ageMs)}前完成`, tone: "healthy" };
  }
  return { label: "需更新", detail: `${formatElapsedMs(ageMs)}前完成`, tone: "warning" };
}

export function workerDisplay(status: WorkerStatus | null): {
  label: string;
  detail: string;
  tone: "healthy" | "warning" | "danger" | "neutral";
} {
  if (!status || status.offline) {
    return { label: "离线", detail: "启动 Worker 后任务才会执行", tone: "danger" };
  }
  if (status.stale) {
    return { label: "心跳延迟", detail: `${formatElapsedMs(status.ageMs)}未上报`, tone: "warning" };
  }
  return {
    label: "在线",
    detail: `${status.host ?? "Worker"} · PID ${status.pid ?? "-"}`,
    tone: "healthy"
  };
}

export function collectorLogTaskType(log: Pick<CollectTaskLog, "taskType">): CollectJob["taskType"] | null {
  if (log.taskType === "keyword_collect") return "keyword";
  if (log.taskType === "category_collect") return "category";
  if (log.taskType === "review_voc_collect") return "review_voc";
  if (log.taskType === "competitor_voc_collect") return "competitor_voc";
  if (log.taskType === "data_source_sync") return "data_source_sync";
  return null;
}

export function isReviewVocLog(log: Pick<CollectTaskLog, "taskType">): boolean {
  return collectorLogTaskType(log) === "review_voc";
}

export interface CollectorCatalog {
  keywords: readonly KeywordMonitor[];
  categories: readonly CategoryMonitor[];
  products: readonly OwnedProductListItem[];
}

export function collectorTargetLabel(
  job: Pick<CollectJob, "taskType" | "targetId">,
  catalog: CollectorCatalog,
  log?: CollectTaskLog | null
): CollectorJobTarget {
  if (job.taskType === "review_voc") {
    const product = catalog.products.find((item) => item.id === job.targetId);
    const sku = product?.sku?.trim() || log?.keyword?.trim();
    const marketplace = product?.marketplace?.trim() || log?.marketplace?.trim();
    const asin = product?.asin?.trim();
    return {
      label: sku ? `SKU ${sku}` : `商品 #${job.targetId}`,
      detail: [asin ? `ASIN ${asin}` : "", marketplace, `商品 #${job.targetId}`].filter(Boolean).join(" · ")
    };
  }
  if (job.taskType === "keyword") {
    const keyword = catalog.keywords.find((item) => item.id === job.targetId);
    const name = keyword?.keyword?.trim() || log?.keyword?.trim();
    const marketplace = keyword?.marketplace?.trim() || log?.marketplace?.trim();
    return {
      label: name || `关键词 #${job.targetId}`,
      detail: marketplace || `关键词 #${job.targetId}`
    };
  }
  if (job.taskType === "category") {
    const category = catalog.categories.find((item) => item.id === job.targetId);
    const name = category?.name?.trim() || log?.keyword?.trim();
    const marketplace = category?.marketplace?.trim() || log?.marketplace?.trim();
    return {
      label: name || `类目 #${job.targetId}`,
      detail: marketplace || `类目 #${job.targetId}`
    };
  }
  const source = log?.keyword?.trim();
  return {
    label: source || `数据源 #${job.targetId}`,
    detail: log?.marketplace?.trim() || `数据源 #${job.targetId}`
  };
}

export function collectorPageCountText(log: Pick<CollectTaskLog, "pageCount" | "taskType"> | null | undefined): string {
  if (!log) return "尚无页数";
  if (log.pageCount > 0) return `${log.pageCount} 页`;
  if (isReviewVocLog(log)) return "0 页";
  return "尚无页数";
}

export function reviewVocFailureText(job: Pick<CollectJob, "status" | "errorMessage">, log?: Pick<CollectTaskLog, "status" | "errorMessage"> | null): string {
  if (job.status === "failed") return job.errorMessage?.trim() || "未记录失败原因";
  if (log?.status === "failed") return log.errorMessage?.trim() || "未记录失败原因";
  if (job.status === "pending" && job.errorMessage?.trim()) return job.errorMessage.trim();
  return "-";
}

/**
 * Queue retries stop once retryCount reaches the worker max. A pending job that
 * already recorded an error is waiting for that retry; a failed job has exhausted
 * it unless the message itself is a cooldown the operator can run again later.
 */
export function reviewVocRetryable(job: Pick<CollectJob, "status" | "errorMessage" | "retryCount" | "nextAttemptAt">): boolean | null {
  if (job.status === "completed" || job.status === "processing") return null;
  const message = job.errorMessage?.trim() ?? "";
  if (job.status === "pending") {
    if (!message && job.retryCount === 0 && !job.nextAttemptAt) return null;
    return job.retryCount < COLLECTOR_MAX_QUEUE_RETRIES;
  }
  if (TERMINAL_REVIEW_FAILURE.test(message) && !RETRYABLE_REVIEW_FAILURE.test(message)) return false;
  if (job.retryCount < COLLECTOR_MAX_QUEUE_RETRIES) return true;
  return RETRYABLE_REVIEW_FAILURE.test(message);
}

export function reviewVocRetryText(job: Pick<CollectJob, "status" | "errorMessage" | "retryCount" | "nextAttemptAt">): string {
  const retryable = reviewVocRetryable(job);
  if (retryable === null) {
    return job.status === "processing" ? "执行中" : "-";
  }
  if (job.status === "pending" && (job.errorMessage || job.nextAttemptAt || job.retryCount > 0)) {
    return retryable ? `将重试（${job.retryCount}/${COLLECTOR_MAX_QUEUE_RETRIES}）` : "不再重试";
  }
  return retryable ? "可重试" : "不可重试";
}

export function reviewVocEvidence(
  job: CollectJob,
  catalog: CollectorCatalog,
  log: CollectTaskLog | null,
  now = Date.now()
): CollectorReviewEvidence {
  return {
    target: collectorTargetLabel(job, catalog, log),
    pages: collectorPageCountText(log),
    duration: formatCollectorDuration(job.startedAt, job.completedAt, now),
    failure: reviewVocFailureText(job, log),
    retry: reviewVocRetryText(job),
    retryable: reviewVocRetryable(job)
  };
}

export function matchCollectorLog(
  job: CollectJob,
  logs: readonly CollectTaskLog[],
  catalog: CollectorCatalog,
  now = Date.now()
): CollectTaskLog | null {
  if (!job.startedAt) return null;
  const startedMs = new Date(job.startedAt).getTime();
  if (!Number.isFinite(startedMs)) return null;
  const identity = collectorTargetLabel(job, catalog).label.trim().toLowerCase();
  const bareIdentity = identity.replace(/^(sku|关键词|类目|数据源)\s+/i, "");
  const completedMs = job.completedAt ? new Date(job.completedAt).getTime() : now;
  const upper = Number.isFinite(completedMs) ? completedMs + 15_000 : now + 15_000;
  const candidates = logs.filter((log) => {
    if (logTaskTypeForJob(job.taskType) !== log.taskType) return false;
    if (!logNamesJob(job, log, bareIdentity)) return false;
    const logStart = new Date(log.startTime).getTime();
    return Number.isFinite(logStart) && logStart >= startedMs - 15_000 && logStart <= upper;
  });
  return candidates.sort((left, right) => distanceTo(left, startedMs) - distanceTo(right, startedMs))[0] ?? null;
}

function logTaskTypeForJob(taskType: CollectJob["taskType"]): string {
  if (taskType === "keyword") return "keyword_collect";
  if (taskType === "category") return "category_collect";
  if (taskType === "review_voc") return "review_voc_collect";
  if (taskType === "competitor_voc") return "competitor_voc_collect";
  return "data_source_sync";
}

function logNamesJob(job: CollectJob, log: CollectTaskLog, bareIdentity: string): boolean {
  if (job.taskType === "keyword" && log.keywordId !== null) return log.keywordId === job.targetId;
  const name = log.keyword?.trim().toLowerCase() ?? "";
  return bareIdentity.length > 0 && name === bareIdentity;
}

function distanceTo(log: CollectTaskLog, startedMs: number): number {
  return Math.abs(new Date(log.startTime).getTime() - startedMs);
}

/**
 * One-line summary of the measured collection phase times, e.g.
 * `近 3 天 · 12 次任务 · 平均列表 1.3 秒 / 详情 22.4 秒`.
 * Days without timings are ignored; null when nothing was measured.
 */
export function collectorTrendSummary(
  points: CollectDurationTrendPoint[]
): { label: string; title: string } | null {
  const jobs = points.reduce((sum, point) => sum + point.jobCount, 0);
  const listValues = points
    .map((point) => point.avgListMs)
    .filter((value): value is number => typeof value === "number");
  const detailValues = points
    .map((point) => point.avgDetailMs)
    .filter((value): value is number => typeof value === "number");
  if (jobs === 0 || listValues.length === 0 || detailValues.length === 0) {
    return null;
  }
  const average = (values: number[]) => Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
  const formatMs = (value: number) => (value < 1_000 ? `${value}ms` : `${(value / 1_000).toFixed(1)} 秒`);
  return {
    label: `近 ${points.length} 天 · ${jobs} 次任务 · 平均列表 ${formatMs(average(listValues))} / 详情 ${formatMs(average(detailValues))}`,
    title: points
      .map((point) => `${point.date}: ${point.jobCount} 次 · 列表 ${point.avgListMs ?? "-"}ms · 详情 ${point.avgDetailMs ?? "-"}ms`)
      .join("\n")
  };
}

/**
 * Detail pages dominate the job when they take most of the measured time for
 * several days in a row. Three consecutive days above 80% is the point where
 * tuning detail collection (cache, early exits, page limits) is worth more than
 * anything else. Days without timings are skipped, not treated as zero.
 */
export function collectorDetailShareWarning(points: CollectDurationTrendPoint[]): string | null {
  const measured = points
    .filter(
      (point) =>
        typeof point.avgListMs === "number" &&
        typeof point.avgDetailMs === "number" &&
        (point.avgListMs as number) + (point.avgDetailMs as number) > 0
    )
    .slice(-3);
  if (measured.length < 3) {
    return null;
  }
  const shares = measured.map(
    (point) => (point.avgDetailMs as number) / ((point.avgListMs as number) + (point.avgDetailMs as number))
  );
  if (shares.some((share) => share <= 0.8)) {
    return null;
  }
  const latest = Math.round(shares[shares.length - 1] * 100);
  return `连续 ${measured.length} 天详情页耗时占比 >80%（最近 ${latest}%），建议优先优化详情采集`;
}

export interface ReviewCriticalPassTotals {
  jobs: number;
  criticalJobs: number;
  criticalReviews: number;
  /** Trigger rate in percent (0-100, rounded). */
  rate: number;
}

/** Aggregate per-marketplace review collection rows into totals. */
export function reviewCriticalPassTotals(
  stats: readonly { jobCount: number; criticalJobCount: number; criticalReviewCount: number }[]
): ReviewCriticalPassTotals | null {
  const jobs = stats.reduce((sum, row) => sum + row.jobCount, 0);
  if (jobs === 0) return null;
  const criticalJobs = stats.reduce((sum, row) => sum + row.criticalJobCount, 0);
  const criticalReviews = stats.reduce((sum, row) => sum + row.criticalReviewCount, 0);
  return {
    jobs,
    criticalJobs,
    criticalReviews,
    rate: Math.round((criticalJobs / jobs) * 100)
  };
}

/** One-line summary of review collection quality (critical pass trigger rate). */
export function reviewCriticalPassSummary(
  stats: readonly { jobCount: number; criticalJobCount: number; criticalReviewCount: number }[]
): { label: string; title: string } | null {
  const totals = reviewCriticalPassTotals(stats);
  if (!totals) return null;
  return {
    label: `Review 采集 ${totals.jobs} 次 · 差评补采 ${totals.criticalJobs} 次（${totals.rate}%）`,
    title: `近 30 天共 ${totals.jobs} 次 Review 采集，其中 ${totals.criticalJobs} 次触发了差评补采，补回 ${totals.criticalReviews} 条差评样本。`
  };
}

/** Human label for a task-type string from the task log. */
export function collectorTypeLabel(taskType: string): string {
  const labels: Record<string, string> = {
    keyword_collect: collectorTaskTypeLabels.keyword,
    category_collect: collectorTaskTypeLabels.category,
    review_voc_collect: collectorTaskTypeLabels.review_voc,
    competitor_voc_collect: "竞品评论",
    data_source_sync: collectorTaskTypeLabels.data_source_sync
  };
  return labels[taskType] ?? (taskType || "-");
}

/** Compact 7-day failure trend for the health panel ("0 · 2 · 1 ..."). */
export function collectFailureTrendLabel(
  daily: readonly { date: string; failedJobs: number }[]
): { label: string; title: string } | null {
  if (daily.length === 0) return null;
  const counts = daily.map((point) => point.failedJobs);
  const peak = Math.max(...counts);
  const peakDay = daily.find((point) => point.failedJobs === peak)?.date ?? "";
  return {
    label: `失败趋势 ${counts.join(" · ")}`,
    title: `逐日失败数（${daily.map((point) => `${point.date.slice(5)}: ${point.failedJobs}`).join("，")}）`
      + (peak > 0 ? `，峰值 ${peak}（${peakDay.slice(5)}）` : "，近 7 天没有失败")
  };
}

/** Failure rate across task types ("5/6（83%）"), null without any jobs. */
export function collectFailureRateLabel(
  byType: readonly { totalJobs: number; failedJobs: number }[]
): { label: string; title: string } | null {
  const totals = byType.reduce(
    (acc, row) => ({ jobs: acc.jobs + row.totalJobs, failed: acc.failed + row.failedJobs }),
    { jobs: 0, failed: 0 }
  );
  if (totals.jobs === 0) return null;
  const rate = Math.round((totals.failed / totals.jobs) * 100);
  return {
    label: `失败率 ${totals.failed}/${totals.jobs}（${rate}%）`,
    title: byType
      .map((row) => `${row.failedJobs}/${row.totalJobs}`)
      .join(" · ")
  };
}

export interface CollectorHealthInput {
  /** Percent of failed jobs in the window, null when there are no jobs. */
  failureRate: number | null;
  /** Percent of review jobs that triggered the critical pass, null when unknown. */
  criticalTriggerRate: number | null;
  /** Detail-page retry cooldowns currently active. */
  coolingAsinCount: number;
  /** Warning text from the duration trend (detail share >80%), null when fine. */
  detailShareWarning: string | null;
  /** Browser pool reuse rate in percent (0-100), null before any acquisition. */
  browserReuseRate?: number | null;
  /** Share of category BSR snapshots collected without gaps, null when unknown. */
  bsrQualityOkRate?: number | null;
  /** Share of keyword runs that stopped before the page plan (percent), null when unknown. */
  keywordPartialRate?: number | null;
  /** Detail-page cache hit rate in percent, null when there were no reads yet. */
  detailCacheHitRate?: number | null;
}

export interface CollectorHealthScore {
  score: number;
  tone: "healthy" | "warning" | "danger";
  /** Human-readable reasons that subtracted points (empty for a clean week). */
  breakdown: string[];
}

/**
 * One number for "is collection healthy right now".
 *
 * Deliberately simple and explainable: start from 100 and subtract for observable
 * problems, so every point lost has a reason the operator can check in the panels
 * below. Weights: failure rate up to 40, cooling detail pages up to 15, review
 * critical-pass saturation 10, detail-share warning 10.
 */
export function collectorHealthScore(input: CollectorHealthInput): CollectorHealthScore {
  let score = 100;
  const breakdown: string[] = [];

  if (input.failureRate !== null && input.failureRate > 10) {
    const penalty = Math.min(40, Math.round((input.failureRate - 10) * 1.2));
    if (penalty > 0) {
      score -= penalty;
      breakdown.push(`失败率 ${input.failureRate}%（-${penalty}）`);
    }
  }
  if (input.coolingAsinCount > 0) {
    const penalty = Math.min(15, input.coolingAsinCount * 3);
    score -= penalty;
    breakdown.push(`${input.coolingAsinCount} 个详情页冷却中（-${penalty}）`);
  }
  if (input.criticalTriggerRate !== null && input.criticalTriggerRate >= 60) {
    score -= 10;
    breakdown.push(`差评补采触发率 ${input.criticalTriggerRate}%（-10）`);
  }
  if (input.detailShareWarning) {
    score -= 10;
    breakdown.push(`详情页耗时占比偏高（-10）`);
  }
  if (input.browserReuseRate !== null && input.browserReuseRate !== undefined && input.browserReuseRate < 50) {
    score -= 5;
    breakdown.push(`浏览器复用率 ${input.browserReuseRate}%（-5）`);
  }
  if (input.bsrQualityOkRate !== null && input.bsrQualityOkRate !== undefined) {
    const penalty = input.bsrQualityOkRate < 50 ? 20 : input.bsrQualityOkRate < 80 ? 10 : 0;
    if (penalty > 0) {
      score -= penalty;
      breakdown.push(`类目采集质量 ok 率 ${input.bsrQualityOkRate}%（-${penalty}）`);
    }
  }
  if (input.keywordPartialRate !== null && input.keywordPartialRate !== undefined) {
    const penalty = input.keywordPartialRate >= 50 ? 20 : input.keywordPartialRate >= 25 ? 10 : 0;
    if (penalty > 0) {
      score -= penalty;
      breakdown.push(`关键词 partial 率 ${input.keywordPartialRate}%（-${penalty}）`);
    }
  }
  if (input.detailCacheHitRate !== null && input.detailCacheHitRate !== undefined && input.detailCacheHitRate < 20) {
    score -= 5;
    breakdown.push(`详情缓存命中率 ${input.detailCacheHitRate}%（-5）`);
  }

  const clamped = Math.max(0, Math.min(100, score));
  return {
    score: clamped,
    tone: clamped >= 80 ? "healthy" : clamped >= 60 ? "warning" : "danger",
    breakdown
  };
}

/** Critical vs helpful pass mix ("差评 3 次 · 有用 1 次"). */
export function reviewPassMixSummary(
  stats: readonly { criticalJobCount: number; helpfulJobCount: number }[]
): { label: string; title: string } | null {
  if (stats.length === 0) return null;
  const critical = stats.reduce((sum, row) => sum + row.criticalJobCount, 0);
  const helpful = stats.reduce((sum, row) => sum + row.helpfulJobCount, 0);
  if (critical === 0 && helpful === 0) return null;
  return {
    label: `补采构成：差评 ${critical} 次 · 有用 ${helpful} 次`,
    title: `近 30 天差评补采 ${critical} 次（critical 页），有用评论补采 ${helpful} 次（helpful 页）`
  };
}

export interface QualityGapStreak {
  category: string;
  sourceName: string;
  /** Number of consecutive calendar days with a gap, ending on latestDate. */
  days: number;
  latestDate: string;
  latestIssue: string | null;
}

/**
 * Collapse gap rows into per-category streaks: a category that misses ranks on
 * consecutive days is a different problem from a one-off partial run.
 */
export function qualityGapStreaks(
  rows: readonly {
    category: string;
    sourceName: string;
    snapshotDate: string;
    issue: string | null;
  }[]
): QualityGapStreak[] {
  const byScope = new Map<string, { category: string; sourceName: string; dates: Map<string, string | null> }>();
  for (const row of rows) {
    const key = `${row.category}|${row.sourceName}`;
    const entry = byScope.get(key) ?? { category: row.category, sourceName: row.sourceName, dates: new Map() };
    if (!entry.dates.has(row.snapshotDate)) {
      entry.dates.set(row.snapshotDate, row.issue ?? null);
    }
    byScope.set(key, entry);
  }

  const streaks: QualityGapStreak[] = [];
  for (const entry of byScope.values()) {
    const dates = [...entry.dates.keys()].sort().reverse();
    if (dates.length === 0) continue;
    let days = 1;
    for (let index = 1; index < dates.length; index += 1) {
      const newer = Date.parse(`${dates[index - 1]}T00:00:00.000Z`);
      const older = Date.parse(`${dates[index]}T00:00:00.000Z`);
      if (!Number.isFinite(newer) || !Number.isFinite(older)) break;
      if (Math.round((newer - older) / 86_400_000) !== 1) break;
      days += 1;
    }
    streaks.push({
      category: entry.category,
      sourceName: entry.sourceName,
      days,
      latestDate: dates[0],
      latestIssue: entry.dates.get(dates[0]) ?? null
    });
  }

  return streaks.sort((left, right) => right.days - left.days || right.latestDate.localeCompare(left.latestDate));
}

export interface CollectorHealthAdvice {
  label: string;
  detail: string;
}

/**
 * Turn the score breakdown into one actionable next step.
 *
 * The score already explains *what* is wrong; operators still need to know what
 * to look at first. Rules follow the deduction weights (failure rate first).
 */
export function collectorHealthAdvice(breakdown: readonly string[]): CollectorHealthAdvice | null {
  const has = (prefix: string) => breakdown.some((item) => item.includes(prefix));
  if (has("失败率")) {
    return {
      label: "先查失败原因",
      detail: "展开失败分布查看高频错误：封锁类需要换出口/降频，解析类需要更新选择器。"
    };
  }
  if (has("类目采集质量")) {
    return {
      label: "检查类目采集缺口",
      detail: "在「近 7 天类目采集缺口」里确认缺失排名属于偶发还是连续，连续缺口优先排查页面结构变化。"
    };
  }
  if (has("关键词 partial 率")) {
    return {
      label: "调整关键词时间预算",
      detail: "高频 partial 词通常翻页深/详情多，可提高单任务时间预算或减少这些词的 crawlPages。"
    };
  }
  if (has("详情页冷却")) {
    return {
      label: "处理冷却中的详情页",
      detail: "详情页连续失败可能是一时限流或页面已失效，可在冷却面板手动解除或等待到期重试。"
    };
  }
  if (has("差评补采触发率")) {
    return {
      label: "复核评论样本偏差",
      detail: "差评补采频繁说明最新评论偏正面，评估是否需要更多补采页数或调整评论采集策略。"
    };
  }
  if (has("详情缓存命中率")) {
    return {
      label: "检查详情缓存命中",
      detail: "命中率低通常意味着缓存键（日期/配送范围）频繁变化或共享未生效，检查采集上下文与 detailCacheVariant。"
    };
  }
  if (has("浏览器复用率")) {
    return {
      label: "检查浏览器稳定性",
      detail: "复用率低通常意味着浏览器崩溃或反复重启，查看采集日志中的启动失败原因。"
    };
  }
  if (has("详情页耗时占比")) {
    return {
      label: "优化详情页耗时",
      detail: "详情页占比过高时优先降详情并发或缩短等待，把时间留给列表页覆盖。"
    };
  }
  return null;
}
