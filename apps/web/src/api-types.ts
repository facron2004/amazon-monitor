import type {
  AlertLog,
  BestsellerRankSnapshot,
  BrandMatrixSnapshot,
  BsrSnapshotQuality,
  BsrSourceType,
  CategoryDailyKpiSnapshot,
  CategoryMonitor,
  CategorySignalLog,
  NotificationSendLog,
  DailyChange,
  InsightEvent,
  InsightReviewResult,
  CompetitorReviewSample,
  DetailRetryState,
  ReviewTheme,
  KeywordMonitor,
  KeywordSerpSummary,
  SerpSnapshot,
  StrategyTag,
} from "@amazon-monitor/shared";
import type {
  CompetitorSourceFilter,
  CompetitorTierFilter,
} from "./constants/competitors";

export interface DetailCacheStats {
  hits: number;
  misses: number;
  bySource: {
    keyword: { hits: number; misses: number };
    category: { hits: number; misses: number };
  };
}

export interface BrowserPoolStats {
  launches: number;
  reuses: number;
  concurrentPeak: number;
  activeLeases: number;
  idleCloses: number;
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
