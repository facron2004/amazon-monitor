import type { NullableNumber } from "./types-common.js";
import type { SerpSnapshot } from "./types-products.js";

export type ChangeType =
  | "price_drop"
  | "price_rise"
  | "new_coupon"
  | "coupon_disappeared"
  | "coupon_strengthened"
  | "coupon_weakened"
  | "rank_up"
  | "rank_down"
  | "entered_top_10"
  | "entered_top_20"
  | "new_sponsored"
  | "sponsored_disappeared"
  | "new_competitor"
  | "dropped_competitor"
  | "historical_low";

export interface DailyChange {
  orgId?: number;
  asin: string;
  keyword: string;
  marketplace: string;
  snapshotDate: string;
  yesterdayRank: NullableNumber;
  todayRank: NullableNumber;
  rankChange: NullableNumber;
  yesterdayPrice: NullableNumber;
  todayPrice: NullableNumber;
  priceChange: NullableNumber;
  priceChangeRate: NullableNumber;
  yesterdaySponsored: boolean | null;
  todaySponsored: boolean | null;
  changeType: ChangeType;
  title: string;
  brand: string | null;
}

export type AlertLevel = "critical" | "high" | "medium" | "low";

export interface AlertLog {
  id?: number;
  orgId?: number;
  alertDate: string;
  alertType: string;
  alertLevel: AlertLevel;
  keyword: string;
  asin: string;
  title: string;
  brand: string | null;
  alertContent: string;
  oldValue: string | null;
  newValue: string | null;
  status: "pending" | "viewed" | "followed" | "ignored";
  createdAt?: string;
}

export interface AnalyzeDailyChangesInput {
  today: SerpSnapshot[];
  yesterday: SerpSnapshot[];
  historyLowestPrices: Record<string, NullableNumber>;
}

export interface DailyAnalysisResult {
  changes: DailyChange[];
  alerts: AlertLog[];
}

export interface PriceBandSummary {
  count: number;
  minPrice: NullableNumber;
  maxPrice: NullableNumber;
  averagePrice: NullableNumber;
}

/** SERP competition mix for the keyword's report day (ads/badges/coupons). */
export interface DailyReportCompetition {
  cardCount: number;
  sponsoredCount: number;
  badgeCount: number;
  couponCount: number;
  /** Ads share from the previous 7 days (percent), null when there is no history. */
  previousAdsShare: number | null;
}

export interface DailyReportInput {
  date: string;
  keyword: string;
  analysis: DailyAnalysisResult;
  priceBand: PriceBandSummary;
  failedKeywords?: string[];
  competition?: DailyReportCompetition | null;
}

export interface DashboardSummary {
  keywordCount: number;
  activeKeywordCount: number;
  categoryMonitorCount: number;
  activeCategoryCount: number;
  todaySnapshotCount: number;
  categorySnapshotCount: number;
  competitorCount: number;
  alertCount: number;
  categorySignalCount: number;
  criticalAlertCount: number;
  latestReportDate: string | null;
}

export interface DashboardSalesPoint {
  date: string;
  salesAmount: NullableNumber;
}

export interface DashboardMarketplaceOperations {
  marketplace: string;
  /** Present when the underlying operational fact carries a native currency. */
  currency?: string | null;
  metricProductCount: number;
  salesAmount: NullableNumber;
  previousSalesAmount: NullableNumber;
  orders: NullableNumber;
  adSpend: NullableNumber;
  acos: NullableNumber;
  grossMargin: NullableNumber;
  sevenDaySales: DashboardSalesPoint[];
}

export interface DashboardOperationsSummary {
  date: string;
  activeProductCount: number;
  productMetricCount: number;
  inventoryRiskSkuCount: number;
  openTaskCount: number;
  lastSyncedAt: string | null;
  marketplaces: DashboardMarketplaceOperations[];
}

export interface DashboardOverviewResponse extends DashboardSummary {
  operations: DashboardOperationsSummary;
}

export interface CollectTaskLog {
  id: number;
  orgId: number;
  taskType: string;
  keywordId: number | null;
  keyword: string | null;
  marketplace: string | null;
  status: "success" | "failed" | "running";
  startTime: string;
  endTime: string | null;
  pageCount: number;
  successCount: number;
  failCount: number;
  errorMessage: string | null;
  retryCount: number;
  createdAt: string;
  /** Phase split measured by the collector: SERP/list work vs detail-page work. */
  listMs?: number | null;
  detailMs?: number | null;
  /** Cards parsed from the list pages and detail pages actually read. */
  cardCount?: number | null;
  detailCount?: number | null;
  /** Supplementary `filterByStar=critical` review pages requested and their reviews. */
  criticalPageCount?: number | null;
  criticalReviewCount?: number | null;
  /** Supplementary `sortBy=helpful` review pages requested and their reviews. */
  helpfulPageCount?: number | null;
  helpfulReviewCount?: number | null;
  topStarPageCount?: number | null;
  topStarReviewCount?: number | null;
}

/** Per-ASIN detail-page retry memory (repeated failures get a cooldown). */
export interface DetailRetryState {
  orgId: number;
  marketplace: string;
  asin: string;
  consecutiveFailures: number;
  lastFailedAt: string | null;
  nextRetryAt: string | null;
  lastError: string | null;
  /** How many times this ASIN recovered after a cooldown (success after failures). */
  recoveredCount: number;
  lastRecoveredAt: string | null;
  updatedAt: string;
}

/** One day of measured collection phase times (list vs detail work). */
export interface CollectDurationTrendPoint {
  date: string;
  jobCount: number;
  avgListMs: number | null;
  avgDetailMs: number | null;
}

/** One category/date with a collection gap (partial or empty quality). */
export interface BsrQualityIssueRow {
  snapshotDate: string;
  sourceType: string;
  category: string;
  sourceName: string;
  qualityStatus: string;
  issue: string | null;
  actualCount: number;
  expectedCount: number | null;
}

export interface BsrQualityIssuesResponse {
  days: number;
  rows: BsrQualityIssueRow[];
}

/** One-shot collectors overview used by desktop/agent clients. */
export interface CollectorOverviewResponse {
  generatedAt: string;
  queue: { pending: number; processing: number; failed: number; oldestPendingMinutes: number | null };
  throughput: { jobs: number; failures: number; failureRate: number };
  bsrQuality: { ok: number; partial: number; empty: number; total: number; okRate: number };
  keywordCoverage: { jobs: number; partialJobs: number; partialRate: number };
  detailCache: { hits: number; misses: number; hitRate: number };
  serpCoverage: { lowKeywordDays: number; repeatedKeywords: number };
}

/** One keyword/day SERP render coverage point. */
export interface KeywordSerpCoverageRow {
  keyword: string;
  marketplace: string;
  date: string;
  cards: number;
  pages: number;
  /** cards / (pages * 16), clipped to 0-100. */
  coverageRate: number;
}

export interface KeywordSerpCoverageResponse {
  days: number;
  rows: KeywordSerpCoverageRow[];
  lowCoverage: KeywordSerpCoverageRow[];
}

/** Derived operational alert for the collectors view. */
export interface CollectorOperationalAlert {
  code:
    | "queue_stuck"
    | "failure_rate"
    | "bsr_quality"
    | "keyword_partial"
    | "detail_cache_low"
    | "top_star_frequent"
    | "keyword_render_gap"
    | "retention_disabled";
  severity: "warning" | "info";
  title: string;
  detail: string;
}

export interface CollectorAlertsResponse {
  alerts: CollectorOperationalAlert[];
  generatedAt: string;
}

/** Queue depth and age per task type (operational pacing signal). */
export interface CollectorQueueSummaryRow {
  taskType: string;
  pending: number;
  processing: number;
  failed: number;
  /** Age in minutes of the oldest pending job (null when nothing is pending). */
  oldestPendingMinutes: number | null;
  /** ISO timestamp of the oldest pending job (null when nothing is pending). */
  oldestPendingAt: string | null;
}

export interface CollectorQueueSummaryResponse {
  rows: CollectorQueueSummaryRow[];
  totals: { pending: number; processing: number; failed: number };
}

/** One day/task-type slice of collection throughput. */
export interface CollectorThroughputPoint {
  date: string;
  taskType: string;
  marketplace: string;
  jobs: number;
  failures: number;
  pages: number;
  cards: number;
  /** Mean wall-clock duration in seconds (null when no finished run carried times). */
  avgDurationSeconds: number | null;
}

export interface CollectorThroughputResponse {
  days: number;
  rows: CollectorThroughputPoint[];
}

/** Keyword collection coverage over a window (full vs partial page runs). */
export interface KeywordCoverageSummaryResponse {
  days: number;
  jobs: number;
  /** Jobs whose task log carried the "Partial collection" note. */
  partialJobs: number;
  partialRate: number;
  /** Keywords responsible for most partial runs (top 5). */
  topKeywords: Array<{ keyword: string; partialJobs: number }>;
}

/** BSR snapshot quality counts for the collectors health view. */
export interface BsrQualitySummaryResponse {
  days: number;
  ok: number;
  partial: number;
  empty: number;
  total: number;
}

/** Failure overview for the collectors health view. */
export interface CollectFailureTypeRow {
  taskType: string;
  totalJobs: number;
  failedJobs: number;
}

export interface CollectFailureErrorRow {
  taskType: string;
  message: string;
  count: number;
}

export interface CollectFailureSummary {
  byType: CollectFailureTypeRow[];
  topErrors: CollectFailureErrorRow[];
  daily: CollectFailureDayPoint[];
}

/** One day of collection failures (for the 7-day failure trend). */
export interface CollectFailureDayPoint {
  date: string;
  totalJobs: number;
  failedJobs: number;
}

export interface CollectFailureSummaryResponse {
  days: number;
  byType: CollectFailureTypeRow[];
  topErrors: CollectFailureErrorRow[];
  daily: CollectFailureDayPoint[];
}

/** Review collection quality: how often the critical pass triggered per marketplace. */
export interface ReviewCriticalPassStat {
  marketplace: string | null;
  jobCount: number;
  criticalJobCount: number;
  criticalReviewCount: number;
  /** Jobs that used the helpful-sorted pass and the reviews it added. */
  helpfulJobCount: number;
  helpfulReviewCount: number;
  topStarJobCount?: number;
  topStarReviewCount?: number;
}

export interface ReviewCriticalPassStatsResponse {
  days: number;
  stats: ReviewCriticalPassStat[];
}

export interface CollectDurationTrendResponse {
  days: number;
  points: CollectDurationTrendPoint[];
}

export interface CollectTaskLogListResponse {
  logs: CollectTaskLog[];
  total: number;
  limit: number;
  offset: number;
}

export interface CollectJob {
  id: number;
  orgId: number;
  taskType: "keyword" | "category" | "data_source_sync" | "review_voc" | "competitor_voc";
  targetId: number;
  date: string;
  forceRefresh: boolean;
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  errorMessage: string | null;
  retryCount: number;
  nextAttemptAt: string | null;
}

export interface CollectorTargetCatalog {
  keywords: Array<{ id: number; keyword: string; marketplace: string }>;
  categories: Array<{ id: number; name: string; marketplace: string }>;
  products: Array<{ id: number; sku: string; asin: string; marketplace: string }>;
}

export interface CollectorJobPage {
  jobs: CollectJob[];
  total: number;
  limit: number;
  offset: number;
  targets?: CollectorTargetCatalog;
}

/**
 * Aggregated last-known state of the collection queue for a single task type.
 * Powers the dashboard "data freshness" badge.
 */
export interface CollectionFreshness {
  taskType: "keyword" | "category" | "review_voc";
  lastCompletedAt: string | null;
  lastStartedAt: string | null;
  lastStatus: "completed" | "failed" | "pending" | "processing" | null;
  dataSource: string | null;
  lastSyncedAt: string | null;
  syncStatus: "pending" | "success" | "partial" | "failed" | "manual" | null;
  syncError: string | null;
  /** Whether the organization has configured this source; unconfigured sources do not lower the aggregate badge. */
  configured?: boolean;
  totalJobs: number;
  failedJobs: number;
}

/**
 * Snapshot of the collection queue's health — pending/processing counts and
 * how long the oldest pending job has been waiting. Powers the topbar
 * "待处理 / 处理中 / 最老等待" indicator.
 */
export interface QueueStats {
  pendingCount: number;
  processingCount: number;
  completedRecentCount: number;
  failedRecentCount: number;
  /** Milliseconds since the oldest due pending job was queued. 0 when none are due. */
  oldestPendingAgeMs: number;
  /** Pending jobs still in a future retry backoff; not included in oldestPendingAgeMs. */
  retryBackoffCount?: number;
  nextRetryAt?: string | null;
}

/**
 * Live health snapshot of the background collection Worker process.
 *
 * The Worker writes a heartbeat row every poll iteration; the API reads the
 * most recent row and reports the gap. Powers the topbar "online / stale /
 * offline" indicator so a dead Worker can be spotted at a glance instead of
 * only via the queue stalling.
 *
 * `alive` is computed server-side from `ageMs` against a freshness window —
 * callers should treat it as authoritative and not recompute it.
 */
export interface WorkerStatus {
  /** True when a Worker heart-beated within `liveThresholdMs` (default 15s). */
  alive: boolean;
  /** True when a heart-beat exists but it is older than `liveThresholdMs` but newer than `staleThresholdMs`. */
  stale: boolean;
  /** True when the most recent heart-beat is older than `staleThresholdMs` (default 60s) or no row exists. */
  offline: boolean;
  /** Milliseconds since the last heart-beat. `null` when no Worker has ever reported. */
  ageMs: number | null;
  /** Stable identifier of the Worker instance (changes on each restart). */
  workerId: string | null;
  /** Process ID reported by the Worker. */
  pid: number | null;
  /** Hostname reported by the Worker. */
  host: string | null;
  /** ISO timestamp of the current Worker process start. */
  startedAt: string | null;
  /** ISO timestamp of the last heart-beat. */
  lastBeatAt: string | null;
  /** Application version the Worker is running. */
  version: string | null;
  /** Most recent job ID touched by this Worker (informational). */
  lastJobId: number | null;
  /** Status of `lastJobId` — useful for surfacing "the last job failed". */
  lastStatus: "pending" | "processing" | "completed" | "failed" | null;
}
