import type {
  AlertLog,
  BestsellerRankSnapshot,
  BrandMatrixSnapshot,
  BsrQualitySummaryResponse,
  BsrSnapshotQuality,
  BsrSourceType,
  CategoryDailyKpiSnapshot,
  CategoryMonitor,
  CategorySignalLog,
  CollectFailureSummary as SharedCollectFailureSummary,
  CollectFailureSummaryResponse as SharedCollectFailureSummaryResponse,
  CollectTaskLog as SharedCollectTaskLog,
  NotificationSendLog,
  DailyChange,
  InsightEvent,
  InsightReviewResult,
  CompetitorReviewSample,
  DetailRetryState,
  ReviewTheme,
  KeywordMonitor,
  KeywordCoverageSummaryResponse,
  KeywordSerpSummary,
  ReviewCriticalPassStatsResponse,
  SerpSnapshot,
  StrategyTag,
} from "@amazon-monitor/shared";
import type {
  CompetitorSourceFilter,
  CompetitorTierFilter,
} from "./constants/competitors";

export interface CategoryBrandQuadrantResponse {
  categoryId: number;
  date: string;
  marketplace: string;
  coverage: { collected: number; target: number };
  medianPrice: number | null;
  medianRating: number | null;
  summary: {
    medianPrice: number | null;
    medianRating: number | null;
    priceHighRatingHigh: number;
    priceHighRatingLow: number;
    priceLowRatingHigh: number;
    priceLowRatingLow: number;
    total: number;
  };
  quadrants: {
    medianPrice: number | null;
    medianRating: number | null;
    highPriceHighRating: string[];
    highPriceLowRating: string[];
    lowPriceHighRating: string[];
    lowPriceLowRating: string[];
    stats: {
      highPriceHighRating: { count: number; avgPrice: number | null; avgRating: number | null };
      highPriceLowRating: { count: number; avgPrice: number | null; avgRating: number | null };
      lowPriceHighRating: { count: number; avgPrice: number | null; avgRating: number | null };
      lowPriceLowRating: { count: number; avgPrice: number | null; avgRating: number | null };
    };
  };
  pricePercentiles: { p25: number | null; p50: number | null; p75: number | null };
  opportunities: Array<{
    brand: string;
    avgPrice: number;
    avgRating: number;
    avgReviewCount: number | null;
  }>;
}

export interface CollectorThroughputPoint {
  date: string;
  taskType: string;
  marketplace: string;
  jobs: number;
  failures: number;
  pages: number;
  cards: number;
  avgDurationSeconds: number | null;
}

export interface CollectorThroughputResponse {
  days: number;
  rows: CollectorThroughputPoint[];
  byMarketplace?: Array<{ marketplace: string; jobs: number; failures: number }>;
}

export type CollectorLimitValue = number | string | boolean | { width: number; height: number };

export interface KeywordSerpCoverageRow {
  keyword: string;
  marketplace: string;
  date: string;
  cards: number;
  pages: number;
  coverageRate: number;
}

export interface KeywordSerpCoverageResponse {
  days: number;
  rows: KeywordSerpCoverageRow[];
  lowCoverage: KeywordSerpCoverageRow[];
}

export interface CollectorOverviewResponse {
  generatedAt: string;
  queue: { pending: number; processing: number; failed: number; oldestPendingMinutes: number | null };
  throughput: { jobs: number; failures: number; failureRate: number };
  bsrQuality: { ok: number; partial: number; empty: number; total: number; okRate: number };
  keywordCoverage: { jobs: number; partialJobs: number; partialRate: number };
  detailCache: { hits: number; misses: number; hitRate: number };
  serpCoverage: { lowKeywordDays: number; repeatedKeywords: number };
}

export interface CollectorOperationalAlert {
  code: string;
  severity: "warning" | "info";
  title: string;
  detail: string;
}

export interface CollectorAlertsResponse {
  alerts: CollectorOperationalAlert[];
  generatedAt: string;
  readouts?: CollectorAlertReadouts;
}

export interface CollectorAlertReadouts {
  queueSummary: CollectorQueueSummaryResponse;
  failureSummary: CollectFailureSummaryResponse;
  bsrQuality: BsrQualitySummaryResponse;
  keywordCoverage: KeywordCoverageSummaryResponse;
  detailCache: DetailCacheStats;
  reviewCriticalStats: ReviewCriticalPassStatsResponse;
  keywordSerpCoverage: KeywordSerpCoverageResponse;
}

export interface CollectFailureMarketplaceRow {
  marketplace: string;
  totalJobs?: number;
  failedJobs?: number;
  jobs?: number;
  failures?: number;
  blockedJobs?: number;
}

export interface CollectFailureSummary extends SharedCollectFailureSummary {
  byErrorCategory?: Record<string, number>;
  byMarketplace?: CollectFailureMarketplaceRow[];
}

export interface CollectFailureSummaryResponse extends SharedCollectFailureSummaryResponse {
  byErrorCategory?: Record<string, number>;
  byMarketplace?: CollectFailureMarketplaceRow[];
}

export interface CollectorTaskLog extends SharedCollectTaskLog {
  errorCategory?: string | null;
  httpStatus?: number | null;
  detailBreakerTripped?: boolean | null;
  zipVerified?: boolean | null;
  proxyUsed?: string | null;
}

export interface CollectorLimitsResponse {
  search: Record<string, CollectorLimitValue>;
  detail: Record<string, CollectorLimitValue>;
  category: Record<string, CollectorLimitValue>;
  browser: Record<string, CollectorLimitValue>;
  review: Record<string, CollectorLimitValue>;
  worker: Record<string, CollectorLimitValue>;
  budgets: Record<string, CollectorLimitValue>;
  retention: Record<string, CollectorLimitValue>;
  thresholds: Record<string, CollectorLimitValue>;
  proxy?: Record<string, CollectorLimitValue>;
  breaker?: Record<string, CollectorLimitValue>;
  reviewBreakerThreshold?: number;
  collectBreakerThreshold?: number;
  detailFailureLimit?: number;
  marketplaceFidelityMode?: string;
  proxyFailClosed?: boolean;
}

export type CollectorLimits = CollectorLimitsResponse;

export interface CollectorQueueSummaryRow {
  taskType: string;
  pending: number;
  processing: number;
  failed: number;
  oldestPendingMinutes: number | null;
  oldestPendingAt: string | null;
  retryBackoffCount?: number;
  nextRetryAt?: string | null;
}

export interface CollectorQueueSummaryResponse {
  rows: CollectorQueueSummaryRow[];
  totals: { pending: number; processing: number; failed: number };
}

export interface DetailCacheStats {
  hits: number;
  misses: number;
  bySource: {
    keyword: { hits: number; misses: number };
    category: { hits: number; misses: number };
  };
}

export interface BrowserPoolProxyStats {
  configuredStaticProxies: number;
  activeStaticProxies: number;
  coolingDownStaticProxies?: number;
  maxFailures: number;
  dynamicApiConfigured: boolean;
  dynamicApiFailureCount: number;
  directConnectionRequests: number;
  exhaustedEvents: number;
  lastExhaustedAt: string | null;
  failClosed?: boolean;
}

export interface CollectorBreakerState {
  taskType: string;
  marketplace: string;
  consecutiveBlocks: number;
  pausedUntil: string | null;
  pausedForMs: number;
}

export interface CollectorPacerState {
  minIntervalMs: number;
  jitterMs: number;
  blockPenaltyMs?: number;
  consecutiveBlocks: number;
  cooldownRemainingMs: number;
}

export interface BrowserPoolStats {
  launches: number;
  reuses: number;
  concurrentPeak: number;
  activeLeases: number;
  idleCloses: number;
  proxy?: BrowserPoolProxyStats;
  breakers?: CollectorBreakerState[];
  pacers?: Record<string, CollectorPacerState>;
  source?: "local" | "worker_heartbeat";
  snapshotAt?: string | null;
}

export interface DetailRetryStatesResponse {
  coolingDownOnly: boolean;
  limit: number;
  states: DetailRetryState[];
}

export interface CompetitorReviewSamplesResponse {
  asin: string;
  marketplace: string;
  limit: number;
  offset: number;
  samples: CompetitorReviewSample[];
  /** Complaint themes of the competitor's collected reviews. */
  themes: ReviewTheme[];
  /** Complaint themes of our own reviews from the last 90 days. */
  ownThemes: ReviewTheme[];
  ownReviewCount: number;
}

export interface KeywordDetail {
  keyword: KeywordMonitor | null;
  snapshots: SerpSnapshot[];
  changes: DailyChange[];
  alerts: AlertLog[];
  serpSummaries: KeywordSerpSummary[];
}

export interface DailyReportResponse {
  date: string;
  keyword: string | null;
  markdown: string;
}

export interface CategoryDetail {
  category: CategoryMonitor | null;
  snapshots: BestsellerRankSnapshot[];
  brandMatrix: BrandMatrixSnapshot[];
  signals: CategorySignalLog[];
  report: string;
  yesterdayKpiSnapshot: CategoryDailyKpiSnapshot | null;
  /** Present since the category detail endpoint enriches its payload. */
  coverage?: { collected: number; target: number };
  pricePercentiles?: { p25: number | null; p50: number | null; p75: number | null };
}

export interface CategoryReportResponse {
  date: string;
  categoryId: number | null;
  markdown: string;
}

export type InsightReportPeriod = "weekly" | "monthly";

export interface PeriodInsightReportBrand {
  brand: string;
  eventCount: number;
  topScore: number;
  coreRiskCount: number;
  strategyTags: StrategyTag[];
  representativeEventTitle: string;
  suggestedAction: string;
}

export interface PeriodInsightReportSummary {
  totalEvents: number;
  sLevelCount: number;
  aLevelCount: number;
  coreRiskCount: number;
  newBreakoutCount: number;
  reviewDueCount: number;
  overdueReviewDueCount: number;
  reviewedCount: number;
  confirmedCount: number;
  revertedCount: number;
}

export interface PeriodInsightAiSummary {
  status: "disabled" | "generated" | "failed";
  provider: "openai-responses";
  model: string | null;
  text: string | null;
  error: string | null;
  promptVersion: string;
  generatedAt: string | null;
}

export interface PeriodInsightReportResponse {
  period: InsightReportPeriod;
  startDate: string;
  endDate: string;
  days: number;
  summary: PeriodInsightReportSummary;
  topEvents: InsightEvent[];
  topBrands: PeriodInsightReportBrand[];
  reviewDueEvents: InsightEvent[];
  reviewedEvents: InsightEvent[];
  reviewOutcomes: Array<{ result: InsightReviewResult; count: number }>;
  markdown: string;
  aiSummary?: PeriodInsightAiSummary;
}

export interface DatePayload {
  date: string;
}

export interface CategoryPriceHistoryQuery {
  /** Omit to read the whole history of one ASIN instead of a single collection day. */
  date?: string;
  categoryId?: number | null;
  asin?: string | null;
  limit?: number;
}

export interface CategoryActivityEventsQuery extends DatePayload {
  categoryId?: number | null;
  asin?: string | null;
  brand?: string | null;
}

export interface BsrScopeQuery {
  date?: string;
  sourceType?: BsrSourceType;
  sourceId?: number | null;
  category?: string | null;
}

export interface BsrHistoryQuery extends BsrScopeQuery {
  limit?: number;
}

export interface BsrQualityQuery extends BsrScopeQuery {
  qualityStatus?: BsrSnapshotQuality["qualityStatus"];
  limit?: number;
}

export interface DatedBsrScopeQuery extends Omit<BsrScopeQuery, "date"> {
  date: string;
}

export interface KeywordCollectPayload extends DatePayload {
  keywordId?: number;
  forceRefresh?: boolean;
}

export interface CategoryCollectPayload extends DatePayload {
  forceRefresh?: boolean;
}

export interface CompetitorListQuery {
  keywordId?: number | null;
  sourceType?: CompetitorSourceFilter | null;
  tier?: CompetitorTierFilter | null;
}

export interface ProductActivityCalendarQuery {
  date?: DatePayload["date"];
  marketplace?: string | null;
  limitDays?: number;
}

export type NotificationSendDate = NotificationSendLog["reportDate"];
