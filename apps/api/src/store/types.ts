import type {
  ReviewEmbeddingProfile, ReviewEmbeddingCacheKey, ReviewEmbeddingCacheClaim, ReviewEmbeddingChunkInput, ReviewEmbeddingCandidate,
  ReviewEmbeddingCall, ReviewEmbeddingIndexRow, ReviewEmbeddingIndexState,
  ReviewIssueAnnotation, ReviewIssueAnnotationSummary, ReviewIssueAnnotationFilter, SaveReviewIssueAnnotationsInput,
  DataCoverageFilter, DataCoverageSnapshot,
  CompetitorReviewDocument, ReviewDocumentInput, ReviewDocumentFilter,
  ReviewDocumentSource,
  AdDailyMetric,
  AdsMetricListFilter,
  AdsWorkflowSummary,
  AlertRule,
  AlertRuleListFilter,
  AlertLog,
  AiRun,
  AiRunListFilter,
  AiActionFeedback,
  ActionApproval,
  ActionExecution,
  ActionProposal,
  ActionProposalStatus,
  AgentMessage,
  AgentRun,
  AgentRunEvent,
  AgentStep,
  AgentToolCall,
  AgentRunOutput,
  AgentRunStatus,
  AgentSession,
  AsinWatchState,
  AsinWatchStateInput,
  KeywordSerpSummary,
  KeywordCompetitionPoint,
  BestsellerRankSnapshot,
  BrandMatrixSnapshot,
  BsrRankChange,
  BsrRankHistory,
  BsrSnapshotQuality,
  BsrSourceType,
  CategoryDailyKpiSnapshot,
  CategoryMonitor,
  CategoryMonitorInput,
  CategorySnapshotDiffResponse,
  CategorySignalLog,
  CommerceStore,
  CommerceStoreListFilter,
  CollectJob,
  CollectorJobPage,
  CollectDurationTrendPoint,
  ReviewCriticalPassStat,
  CollectFailureSummary,
  CollectTaskLog,
  CompetitorReviewSample,
  CompetitorReviewSyncState,
  DetailRetryState,
  UpsertCompetitorReviewSampleInput,
  UpsertCompetitorReviewSyncStateInput,
  CollectionFreshness,
  WorkerStatus,
  CompetitorActionInsight,
  CompetitorActivityEvent,
  CompetitorFolder,
  CompetitorDailyKpiSnapshot,
  CompetitorKpiComparison,
  CompetitorPoolItem,
  CompetitorSourceType,
  CompetitorTier,
  CreateManualCompetitorInput,
  CreateAiRunInput,
  CreateActionProposalInput,
  CreateAgentRunInput,
  CreateAgentSessionInput,
  CreateDataSourceInput,
  CreateDataSourceSyncRunInput,
  CreateCommerceStoreInput,
  CreateSopInput,
  CreateTaskInput,
  DailyReportArchive,
  DailyReportCoverage,
  DailyReportCoverageStatus,
  PeriodReportArchive,
  PeriodReportCoverage,
  WorkflowReportPeriod,
  DailyChange,
  DashboardOperationsSummary,
  DashboardSummary,
  DataSourceConfig,
  DataSourceDomainHealth,
  DataSourceListFilter,
  DataSourceMappingIssue,
  DataSourceMappingIssueListFilter,
  DataSourceOverrideAudit,
  DataSourceOverrideAuditListFilter,
  CreateDataSourceOverrideAuditInput,
  SpApiConnectionConfig,
  SpApiFactPromotionResult,
  SpApiInventoryFactInput,
  SpApiProductSalesEvidence,
  SpApiSalesTrafficFactInput,
  DataSourceSyncRun,
  DataSourceSyncRunListFilter,
  FinishDataSourceSyncRunInput,
  InsightEvent,
  InsightEventInput,
  InsightEventListParams,
  InsightEventNote,
  InsightEventTaskLink,
  InsightEventTrendPoint,
  InsightReviewResult,
  TopInsightFilterOptions,
  TopInsightFilters,
  InventoryPlanListFilter,
  InventoryReplenishmentPlan,
  InventoryReplenishmentSetting,
  KeywordMonitor,
  KeywordMonitorInput,
  KeywordRankMatrixResponse,
  ListingHealthListFilter,
  NotificationSchedule,
  NotificationScheduleInput,
  NotificationSendLog,
  Organization,
  CreateOwnedProductInput,
  ProductActivityCalendar,
  ProductLink,
  ProductListingHealthItem,
  ProductListingSnapshot,
  ProductPriceHistory,
  ProductProfitPlan,
  ProductProfitPlanFilter,
  ProductProfitSetting,
  PromotionPlan,
  PromotionPlanListFilter,
  PromotionTaskKind,
  CreatePromotionPlanInput,
  ProductReview,
  ProductReviewSyncState,
  UpsertProductReviewSyncStateInput,
  OwnedProduct,
  OwnedProductDailyMetric,
  OwnedProductDetail,
  OwnedProductListItem,
  OwnedProductStatus,
  ProductScore,
  ReviewVocListFilter,
  ReviewVocSummary,
  SerpSnapshot,
  Session,
  Sop,
  Task,
  TaskExecutionInput,
  TaskNote,
  UpdateDataSourceInput,
  UpdateDataSourceMappingIssueInput,
  UpdateCommerceStoreInput,
  UpdatePromotionPlanInput,
  UpdateOwnedProductInput,
  UpsertAdDailyMetricInput,
  UpsertAiActionFeedbackInput,
  UpsertAlertRuleConfigInput,
  UpsertInventoryReplenishmentSettingInput,
  UpsertProductReviewInput,
  UpsertProductListingSnapshotInput,
  UpsertOwnedProductDailyMetricInput,
  UpsertDataSourceDomainHealthInput,
  UpsertDataSourceMappingIssueInput,
  UpsertProductProfitSettingInput,
  User,
  UserRole,
} from "@amazon-monitor/shared";
import type { AgentOsPersistenceAdapter } from "../agent-os/types.js";
import type { IntelligencePersistenceAdapter } from "../agent-os/intelligence-types.js";
import type { ActionExecutionPersistenceAdapter } from "../agent-os/action-execution-types.js";

export type { CollectJob } from "@amazon-monitor/shared";

export type KeywordInput = KeywordMonitorInput;

export interface MonitorStore {
  createKeyword(input: KeywordInput): KeywordMonitor;
  updateKeyword(
    id: number,
    input: Partial<KeywordInput>,
    orgId?: number,
  ): KeywordMonitor;
  markKeywordCollection(
    id: number,
    status: KeywordMonitor["todayStatus"],
  ): void;
  deleteKeyword(id: number, orgId?: number): void;
  getKeyword(id: number, orgId?: number): KeywordMonitor | null;
  listKeywords(filter?: {
    orgId?: number;
    status?: "enabled" | "disabled";
  }): KeywordMonitor[];
  createCategoryMonitor(input: CategoryMonitorInput): CategoryMonitor;
  updateCategoryMonitor(
    id: number,
    input: Partial<CategoryMonitorInput>,
    orgId?: number,
  ): CategoryMonitor;
  markCategoryCollection(
    id: number,
    status: CategoryMonitor["todayStatus"],
  ): void;
  deleteCategoryMonitor(id: number, orgId?: number): void;
  getCategoryMonitor(id: number, orgId?: number): CategoryMonitor | null;
  listCategoryMonitors(filter?: {
    orgId?: number;
    status?: "enabled" | "disabled";
  }): CategoryMonitor[];
}

export interface CategorySnapshotStore {
  deleteCategorySnapshotsForDate(categoryId: number, date: string): void;
  insertCategorySnapshots(items: BestsellerRankSnapshot[]): void;

  /** Delete category BSR snapshots older than the cutoff date; returns rows removed. */
  pruneCategorySnapshotsBefore(cutoffDate: string, orgId?: number): number;
  listCategorySnapshots(filter?: {
    orgId?: number;
    date?: string;
    categoryId?: number;
    asin?: string;
    marketplace?: string;
    brand?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  }): BestsellerRankSnapshot[];
  getPreviousCategorySnapshots(
    categoryId: number,
    beforeDate: string,
    orgId?: number,
  ): BestsellerRankSnapshot[];
  getCategoryCollectionSnapshots(
    categoryId: number,
    date: string,
    orgId: number,
  ): { snapshots: BestsellerRankSnapshot[]; previousSnapshots: BestsellerRankSnapshot[] };
  getCategoryThreeDayRisingAsins(categoryId: number, date: string, orgId: number): Set<string>;
  upsertProductMasterFromCategorySnapshots(
    items: BestsellerRankSnapshot[],
  ): void;
  upsertCompetitorsFromCategorySnapshots(
    items: BestsellerRankSnapshot[],
    activityEvents?: CompetitorActivityEvent[],
    orgId?: number,
  ): void;
  replaceBrandMatrix(
    categoryId: number,
    date: string,
    items: BrandMatrixSnapshot[],
  ): void;
  listBrandMatrix(filter?: {
    orgId?: number;
    date?: string;
    categoryId?: number;
    brand?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
  }): BrandMatrixSnapshot[];
  replaceCategorySignals(
    categoryId: number,
    date: string,
    items: CategorySignalLog[],
  ): void;
  listCategorySignals(filter?: {
    orgId?: number;
    date?: string;
    categoryId?: number;
    limit?: number;
    offset?: number;
  }): CategorySignalLog[];
  replaceProductPriceHistoryForDate(
    categoryId: number,
    date: string,
    items: BestsellerRankSnapshot[],
    previousSnapshots?: readonly BestsellerRankSnapshot[],
  ): void;
  getCategoryReviewPrices(categoryId: number, date: string, orgId: number): Map<string, number | null>;
  listProductPriceHistory(filter?: {
    orgId?: number;
    date?: string;
    categoryId?: number;
    asin?: string;
    marketplace?: string;
    brand?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  }): ProductPriceHistory[];
  replaceCategoryActivityEvents(
    categoryId: number,
    date: string,
    items: CompetitorActivityEvent[],
  ): void;
  listCategoryActivityEvents(filter?: {
    orgId?: number;
    date?: string;
    categoryId?: number;
    asin?: string;
    brand?: string;
    eventType?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  }): CompetitorActivityEvent[];
  saveCategoryReport(date: string, categoryId: number, markdown: string): void;
  getCategoryReport(date: string, categoryId?: number, orgId?: number): string;
  getCategoryProductLink(
    asin: string,
    categoryId?: number,
    orgId?: number,
  ): ProductLink | null;
}

export interface BsrStore {
  replaceBsrRankHistoryForDate(input: {
    sourceType: BsrSourceType;
    sourceId: number;
    date: string;
    items: BsrRankHistory[];
  }): void;
  listBsrRankHistory(filter?: {
    orgId?: number;
    date?: string;
    sourceType?: BsrSourceType;
    sourceId?: number;
    category?: string;
    asin?: string;
    limit?: number;
    offset?: number;
  }): BsrRankHistory[];
  listBsrRankChanges(filter: {
    orgId?: number;
    date: string;
    sourceType?: BsrSourceType;
    sourceId?: number;
    category?: string;
    includeUnchanged?: boolean;
    limit?: number;
    offset?: number;
  }): BsrRankChange[];
  listBsrSnapshotQuality(filter?: {
    orgId?: number;
    date?: string;
    startDate?: string;
    endDate?: string;
    sourceType?: BsrSourceType;
    sourceId?: number;
    category?: string;
    qualityStatus?: string;
    limit?: number;
    offset?: number;
  }): BsrSnapshotQuality[];
  /** ok/partial/empty counts of BSR snapshot quality in the window. */
  /** Keyword collection runs vs partial-page runs in the window. */
  getKeywordCoverageSummary(
    days: number,
    orgId?: number,
  ): { jobs: number; partialJobs: number; topKeywords: Array<{ keyword: string; partialJobs: number }> };

  getBsrQualitySummary(
    days: number,
    orgId?: number,
  ): { ok: number; partial: number; empty: number; total: number };
  recordBsrSnapshotQuality(
    input: Omit<BsrSnapshotQuality, "id" | "createdAt">,
  ): void;
  replaceCompetitorActionInsights(input: {
    sourceType: BsrSourceType;
    sourceId: number | null;
    date: string;
    items: CompetitorActionInsight[];
  }): void;
  listCompetitorActionInsights(filter?: {
    orgId?: number;
    date?: string;
    sourceType?: BsrSourceType;
    sourceId?: number;
    category?: string;
    asin?: string;
    brand?: string;
    insightType?: string;
    limit?: number;
    offset?: number;
  }): CompetitorActionInsight[];
}

export interface InsightReviewUpdate {
  result: InsightReviewResult;
  note: string | null;
  nextReviewDueDate: string | null;
}

export interface InsightEventStore {
  listInsightEvents(params?: InsightEventListParams): InsightEvent[];
  findSnapshotDiffEventCandidates(
    orgId: number,
    date: string,
    asins: readonly string[],
    eventTypes?: readonly InsightEvent["eventType"][],
  ): Pick<InsightEvent, "id" | "eventDate" | "asin" | "eventType" | "categoryId">[];
  listTopInsights(
    date: string,
    limit?: number,
    filters?: TopInsightFilters,
    orgId?: number,
  ): InsightEvent[];
  listTopInsightFilterOptions(
    date: string,
    orgId?: number,
  ): TopInsightFilterOptions;
  getInsightEvent(id: string, orgId?: number): InsightEvent | null;
  listInsightEventNotes(eventId: string, orgId?: number): InsightEventNote[];
  upsertInsightEvent(event: InsightEventInput): InsightEvent;
  upsertInsightEvents(events: InsightEventInput[]): InsightEvent[];
  updateInsightEventStatus(
    id: string,
    status: InsightEvent["status"],
    reviewDueDate?: string | null,
    orgId?: number,
  ): InsightEvent | null;
  updateInsightEventNote(
    id: string,
    note: string,
    orgId?: number,
  ): InsightEvent | null;
  updateInsightEventAssignee(
    id: string,
    assignee: string | null,
    orgId?: number,
  ): InsightEvent | null;
  listReviewDueEvents(
    date: string,
    params?: Omit<InsightEventListParams, "date">,
  ): InsightEvent[];
  /**
   * Counts the dashboard trend buckets in SQL instead of materialising every
   * event row for every day of the window. Accepts only the filters that map
   * 1:1 onto a WHERE clause — the derived filters (evidenceMovement /
   * reviewCadence / actionStage / scoreDriver) and `reviewedOnDate` are not
   * expressible here, so callers must fall back to the row path when they are
   * present. Output is field-identical to summarising
   * `listInsightEvents({ date, limit: 0 })` + `listReviewDueEvents(date, { limit: 0 })`.
   */
  summarizeInsightEventTrend(
    dates: readonly string[],
    params?: Omit<
      InsightEventListParams,
      "date" | "limit" | "offset" | "reviewedOnDate" | "evidenceMovement" | "reviewCadence" | "actionStage" | "scoreDriver"
    >,
  ): InsightEventTrendPoint[];
  claimReviewDueEvents(
    date: string,
    claimId: string,
    options?: { categoryId?: number; orgId?: number; limit?: number },
  ): InsightEvent[];
  releaseReviewClaim(claimId: string): void;
  markInsightEventReviewed(
    id: string,
    result: InsightReviewResult,
    note?: string | null,
    nextReviewDueDate?: string | null,
    orgId?: number,
  ): InsightEvent | null;
  markInsightEventsReviewed(reviews: ReadonlyMap<string, InsightReviewUpdate>, orgId?: number): InsightEvent[];
  listAsinWatchStates(orgId?: number, asins?: readonly string[]): AsinWatchState[];
  upsertAsinWatchState(state: AsinWatchStateInput): AsinWatchState;
}

export interface KeywordSnapshotStore {
  deleteSnapshotsForKeywordDate(keywordId: number, date: string): void;
  insertSnapshots(items: SerpSnapshot[]): void;
  replaceKeywordSerpForDate(keywordId: number, date: string, snapshots: SerpSnapshot[], summaries: KeywordSerpSummary[]): void;

  /** Delete SERP snapshots older than the cutoff date; returns rows removed. */
  pruneSnapshotsBefore(cutoffDate: string, orgId?: number): number;
  listSnapshots(filter?: {
    orgId?: number;
    date?: string;
    keywordId?: number;
    keyword?: string;
    asin?: string;
    marketplace?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  }): SerpSnapshot[];
  getPreviousSnapshots(keywordId: number, beforeDate: string): SerpSnapshot[];
  getHistoryLowestPrices(
    asins: string[],
    orgId?: number,
  ): Record<string, number | null>;
  /** Replace the per-page SERP header rows for one keyword/date (idempotent). */
  replaceKeywordSerpSummaries(
    keywordId: number,
    date: string,
    items: KeywordSerpSummary[],
  ): void;
  listKeywordSerpSummaries(filter?: {
    keywordId?: number;
    date?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  }): KeywordSerpSummary[];
  /** Daily ads/badge/coupon mix of the keyword's SERP snapshots. */
  listKeywordCompetition(
    keywordId: number,
    startDate: string,
    endDate: string,
  ): KeywordCompetitionPoint[];
  upsertCompetitorsFromSnapshots(items: SerpSnapshot[], orgId?: number): void;
}

export interface CompetitorStore {
  listCompetitorReviewCandidates(orgId: number): Array<Pick<CompetitorPoolItem, "id" | "asin" | "marketplace" | "competitorTier" | "latestRank">>;
  listCompetitors(filter?: {
    orgId?: number;
    asins?: readonly string[];
    keywordId?: number;
    keyword?: string;
    sourceType?: CompetitorSourceType;
    tier?: CompetitorTier;
    /** Latest-price band; competitors without an observed price are excluded. */
    priceMin?: number;
    priceMax?: number;
  }): CompetitorPoolItem[];
  getCompetitor(id: number, orgId?: number): CompetitorPoolItem | null;
  createManualCompetitor(
    input: CreateManualCompetitorInput,
    orgId?: number,
  ): CompetitorPoolItem;
  createManualCompetitors(
    inputs: CreateManualCompetitorInput[],
    orgId?: number,
  ): CompetitorPoolItem[];
  addCategoryCompetitor(
    asin: string,
    categoryId: number,
    orgId?: number,
  ): CompetitorPoolItem | null;
  listCompetitorFolders(orgId?: number): CompetitorFolder[];
  captureCompetitorDailyKpiSnapshot(
    orgId: number,
    date: string,
  ): CompetitorDailyKpiSnapshot;
  getCompetitorKpiComparison(
    orgId: number,
    date: string,
  ): CompetitorKpiComparison;
  getProductLink(
    asin: string,
    keywordId?: number,
    orgId?: number,
  ): ProductLink | null;
  getProductActivityCalendar(
    asin: string,
    filter?: {
      orgId?: number;
      marketplace?: string;
      date?: string;
      limitDays?: number;
    },
  ): ProductActivityCalendar | null;
  setKeyCompetitor(
    asin: string,
    isKeyCompetitor: boolean,
    orgId?: number,
  ): CompetitorPoolItem | null;
}

export interface NotificationStore {
  createNotificationSchedule(
    input: NotificationScheduleInput,
    orgId?: number,
  ): NotificationSchedule;
  updateNotificationSchedule(
    id: number,
    input: Partial<NotificationScheduleInput>,
    orgId?: number,
  ): NotificationSchedule;
  deleteNotificationSchedule(id: number, orgId?: number): void;
  getNotificationSchedule(
    id: number,
    orgId?: number,
  ): NotificationSchedule | null;
  listNotificationSchedules(orgId?: number): NotificationSchedule[];
  markNotificationScheduleSent(
    id: number,
    input: {
      sentAt: string;
      sentDate: string;
      status: "success" | "failed";
      errorMessage?: string | null;
    },
    orgId?: number,
  ): void;
  insertNotificationSendLog(
    input: Omit<NotificationSendLog, "id" | "createdAt">,
  ): NotificationSendLog;
  listNotificationSendLogs(
    limit?: number,
    offset?: number,
    orgId?: number,
  ): NotificationSendLog[];
}

interface CompetitorReviewSnapshotInput {
  orgId?: number;
  marketplace: string;
  asin: string;
  snapshotDate: string;
  samples: Array<Omit<UpsertCompetitorReviewSampleInput, "marketplace" | "asin" | "snapshotDate">>;
}

export interface OperationalStore {
  deleteDailyChangesForKeywordDate(
    keyword: string,
    date: string,
    orgId?: number,
  ): void;
  insertDailyChanges(items: DailyChange[], orgId?: number): void;
  listDailyChanges(filter?: {
    orgId?: number;
    date?: string;
    keyword?: string;
  }): DailyChange[];
  deleteAlertsForKeywordDate(
    keyword: string,
    date: string,
    orgId?: number,
  ): void;
  /** Replace one keyword/day's alerts while retaining triage for the same alert type + ASIN. */
  replaceAlertsForKeywordDate(
    keyword: string,
    date: string,
    items: AlertLog[],
    orgId?: number,
  ): void;
  insertAlerts(items: AlertLog[], orgId?: number): void;
  listAlerts(filter?: {
    orgId?: number;
    date?: string;
    status?: string;
    level?: string;
    alertType?: string;
    keyword?: string;
    asin?: string;
    limit?: number;
    offset?: number;
  }): AlertLog[];
  countAlerts(filter?: {
    orgId?: number;
    date?: string;
    status?: string;
    level?: string;
    alertType?: string;
    keyword?: string;
    asin?: string;
  }): number;
  updateAlertStatus(
    id: number,
    status: AlertLog["status"],
    orgId?: number,
  ): AlertLog | null;
  insertTaskLog(
    input: Omit<CollectTaskLog, "id" | "createdAt">,
  ): CollectTaskLog;
  writeCompetitorReviewSamples(input: CompetitorReviewSnapshotInput): void;
  replaceCompetitorReviewSamples(input: CompetitorReviewSnapshotInput): CompetitorReviewSample[];
  listCompetitorReviewSamples(filter?: {
    orgId?: number;
    asin?: string;
    asins?: readonly string[];
    marketplace?: string;
    date?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  }): CompetitorReviewSample[];
  listCompetitorReviewThemeSamples(
    orgId: number, asins: readonly string[], startDate: string, limit: number,
  ): Array<Pick<CompetitorReviewSample, "asin" | "title" | "body" | "rating">>;
  getCompetitorReviewSyncState(
    orgId: number,
    marketplace: string,
    asin: string,
  ): CompetitorReviewSyncState | null;
  upsertCompetitorReviewSyncState(
    input: UpsertCompetitorReviewSyncStateInput,
  ): CompetitorReviewSyncState;

  listTaskLogs(
    limit?: number,
    offset?: number,
    orgId?: number,
  ): CollectTaskLog[];
  /** Queue depth by task type plus the age of the oldest pending job. */
  getQueueSummary(orgId?: number): Array<{
    taskType: string;
    pending: number;
    processing: number;
    failed: number;
    oldestPendingMinutes: number | null;
    oldestPendingAt: string | null;
  }>;

  /** Per keyword/day SERP card coverage (cards vs pages × 16 baseline). */
  getKeywordSerpCoverage(
    days: number,
    orgId?: number,
  ): Array<{
    keyword: string;
    marketplace: string;
    date: string;
    cards: number;
    pages: number;
    coverageRate: number;
  }>;

  /** Daily keyword/category throughput aggregated from the task log. */
  getCollectionThroughput(
    days: number,
    orgId?: number,
  ): Array<{
    date: string;
    taskType: string;
    marketplace: string;
    jobs: number;
    failures: number;
    pages: number;
    cards: number;
    avgDurationSeconds: number | null;
  }>;

  /** Delete task logs older than the retention window; returns removed rows. */
  pruneTaskLogs(days: number, orgId?: number): number;
  countTaskLogs(orgId?: number): number;
  getDetailRetryState(
    orgId: number,
    marketplace: string,
    asin: string,
  ): DetailRetryState | null;
  recordDetailFailure(input: {
    orgId?: number;
    marketplace: string;
    asin: string;
    error: string | null;
    nextRetryAt?: string | null;
    /** Apply nextRetryAt once the new failure count reaches this threshold. */
    cooldownFailureThreshold?: number;
  }): DetailRetryState;
  clearDetailRetryState(
    orgId: number,
    marketplace: string,
    asin: string,
  ): void;
  /** Record that a previously failing ASIN succeeded after its cooldown. */
  markDetailRetryRecovered(
    orgId: number,
    marketplace: string,
    asin: string,
  ): boolean;
  /** Retry memory rows, newest first (optionally only ones still cooling down). */
  listDetailRetryStates(filter?: {
    orgId?: number;
    coolingDownOnly?: boolean;
    limit?: number;
    offset?: number;
  }): DetailRetryState[];

  /** Per-day averages of the measured list/detail phase times. */
  getCollectDurationTrend(
    days: number,
    orgId?: number,
  ): CollectDurationTrendPoint[];
  getReviewCriticalPassStats(
    days: number,
    orgId?: number,
  ): ReviewCriticalPassStat[];
  getCollectFailureSummary(
    days: number,
    orgId?: number,
  ): CollectFailureSummary;
  saveDailyReport(
    date: string,
    keyword: string,
    markdown: string,
    orgId?: number,
  ): void;
  getDailyReport(date: string, keyword?: string, orgId?: number): string;
}

export interface DashboardStore {
  getDashboardSummary(date: string, orgId?: number): DashboardSummary;
  getDashboardOperationsSummary(
    orgId: number,
    date: string,
  ): DashboardOperationsSummary;
}

export interface QueueStore {
  pushJob(
    taskType: CollectJob["taskType"],
    targetId: number,
    date: string,
    orgId?: number,
    options?: { forceRefresh?: boolean },
  ): CollectJob;
  pushJobs(
    taskType: CollectJob["taskType"],
    targets: readonly { id: number; orgId: number }[],
    date: string,
    options?: { forceRefresh?: boolean },
  ): CollectJob[];
  claimNextJob(workerId: string, leaseDurationMs: number): ClaimedCollectJob | null;
  renewJobLease(id: number, leaseOwner: string, leaseToken: string, leaseDurationMs: number): boolean;
  renewJobLeases(
    workerId: string,
    leases: readonly Pick<ClaimedCollectJob, "id" | "leaseToken">[],
    leaseDurationMs: number,
  ): Map<number, string>;
  isJobLeaseActive(id: number, leaseOwner: string, leaseToken: string): boolean;
  completeJob(id: number, leaseOwner: string, leaseToken: string): boolean;
  failJob(
    id: number,
    leaseOwner: string,
    leaseToken: string,
    errorMessage: string,
    maxRetries: number,
    retryAfterMs?: number,
  ): boolean;
  listJobs(limit?: number, offset?: number, orgId?: number): CollectJob[];
  listJobsPage(input: {
    orgId: number;
    limit?: number;
    offset?: number;
    status?: CollectJob["status"];
    taskType?: CollectJob["taskType"];
    query?: string;
    sort?: "newest" | "oldest" | "failures";
    includeTargets?: boolean;
  }): CollectorJobPage;
  cancelJob(id: number, orgId: number): CollectJob | null;
  retryJob(id: number, orgId: number): CollectJob | null;
  getJobStatus(id: number, orgId?: number): CollectJob | null;
  getCollectionFreshness(orgId?: number): CollectionFreshness[];
  getQueueStats(orgId?: number): QueueStats;
  recoverStuckJobs(reason: string): number[];
  recoverExpiredJobLeases(maxRetries: number): number[];
}

export interface ClaimedCollectJob extends CollectJob {
  leaseOwner: string;
  leaseToken: string;
  leaseExpiresAt: string;
}

/**
 * Input for `recordWorkerHeartbeat`. `workerId` is a stable per-process
 * identifier (random UUID at startup) — used as the primary key so the table
 * always reflects the currently-running Worker even after restarts.
 */
export interface WorkerHeartbeatInput {
  workerId: string;
  pid: number;
  host: string;
  startedAt: string;
  version: string;
  lastJobId?: number | null;
  lastStatus?: "pending" | "processing" | "completed" | "failed" | null;
}

export interface WorkerStore {
  recordWorkerHeartbeat(input: WorkerHeartbeatInput): void;
  getWorkerStatus(): WorkerStatus;
}

export interface QueueStats {
  pendingCount: number;
  processingCount: number;
  completedRecentCount: number;
  failedRecentCount: number;
  /** Milliseconds since the oldest pending job was queued. 0 when none pending. */
  oldestPendingAgeMs: number;
}

export interface ProductActivityStore {
  // Re-exported from product-activity-store module
  // Methods are spread into Store via createProductActivityStore
}

export interface ProductStore {
  createProduct(input: CreateOwnedProductInput): OwnedProduct;
  updateProduct(id: number, input: UpdateOwnedProductInput): OwnedProduct;
  getProduct(id: number): OwnedProduct | null;
  getProductBySku(
    orgId: number,
    marketplace: string,
    sku: string,
  ): OwnedProduct | null;
  getProductsBySkus(
    orgId: number,
    marketplace: string,
    skus: readonly string[],
  ): Map<string, Pick<OwnedProduct, "id" | "storeId" | "asin">>;
  getStoreProductAsinMappings(
    orgId: number,
    storeId: number,
    marketplace: string,
  ): Array<Pick<OwnedProduct, "id" | "sku" | "asin">>;
  getProductDetail(id: number, date?: string): OwnedProductDetail | null;
  listReviewCollectionTargets(orgId?: number): Array<Pick<OwnedProduct, "id" | "orgId" | "marketplace">>;
  listProducts(filter?: {
    orgId?: number;
    storeId?: number;
    status?: OwnedProductStatus;
    marketplace?: string;
    brand?: string;
    q?: string;
    date?: string;
    limit?: number;
    offset?: number;
  }): OwnedProductListItem[];
  upsertProductDailyMetric(
    input: UpsertOwnedProductDailyMetricInput,
  ): OwnedProductDailyMetric;
  listProductDailyMetrics(
    productId: number,
    filter?: {
      startDate?: string;
      endDate?: string;
      limit?: number;
      offset?: number;
      /** Internal import/merge path: return the persisted manual row without source promotion. */
      effective?: boolean;
    },
  ): OwnedProductDailyMetric[];
  listOrganizationProductDailyMetrics(
    orgId: number,
    filter?: {
      startDate?: string;
      endDate?: string;
      limit?: number;
      offset?: number;
    },
  ): OwnedProductDailyMetric[];
  getProductRiskScore(id: number, date?: string): ProductScore | null;
  getProductOpportunityScore(id: number, date?: string): ProductScore | null;
}

export interface CommerceStoreStore {
  createCommerceStore(input: CreateCommerceStoreInput): CommerceStore;
  updateCommerceStore(
    id: number,
    input: UpdateCommerceStoreInput,
  ): CommerceStore | null;
  getCommerceStore(id: number): CommerceStore | null;
  listCommerceStores(filter?: CommerceStoreListFilter): CommerceStore[];
}

export interface PromotionStore {
  createPromotionPlan(input: CreatePromotionPlanInput): PromotionPlan;
  updatePromotionPlan(
    id: number,
    input: UpdatePromotionPlanInput,
  ): PromotionPlan | null;
  getPromotionPlan(id: number): PromotionPlan | null;
  listPromotionPlans(filter: PromotionPlanListFilter): PromotionPlan[];
  linkPromotionTask(
    id: number,
    kind: PromotionTaskKind,
    taskId: number,
  ): PromotionPlan;
}

export interface AiRunStore {
  createAiRun(input: CreateAiRunInput): AiRun;
  getAiRun(id: number, orgId: number): AiRun | null;
  listAiRuns(filter?: AiRunListFilter): AiRun[];
  countAiRuns(filter?: AiRunListFilter): number;
  upsertAiActionFeedback(input: UpsertAiActionFeedbackInput): AiActionFeedback;
  listAiActionFeedback(input: {
    orgId: number;
    userId: number;
    runIds: number[];
  }): AiActionFeedback[];
  listAiActionFeedbackForRuns(input: {
    orgId: number;
    runIds: number[];
  }): AiActionFeedback[];
}

export interface ReviewDocumentStore {
  importReviewDocuments(orgId: number, inputs: ReviewDocumentInput[]): { inserted: number; updated: number };
  listReviewDocuments(filter: ReviewDocumentFilter): CompetitorReviewDocument[];
  searchReviewDocuments(filter: ReviewDocumentFilter, query: string): Array<{ document: CompetitorReviewDocument; score: number }>;
  getReviewDocument(id: number, orgId: number): CompetitorReviewDocument | null;
  getReviewDocumentByIdentity(orgId: number, input: Pick<ReviewDocumentInput, "marketplace" | "asin" | "documentType" | "sourceType" | "externalId">): CompetitorReviewDocument | null;
  rebuildReviewDocumentIndex(): void;
}

export interface ReviewEmbeddingStore {
  claimReviewEmbeddingCache(key: ReviewEmbeddingCacheKey, token: string, expiresAt: string): ReviewEmbeddingCacheClaim;
  completeReviewEmbeddingCache(orgId: number, id: number, token: string, vector: number[]): boolean;
  failReviewEmbeddingCache(orgId: number, id: number, token: string, errorCode: string): void;
  prepareReviewEmbeddingIndex(orgId: number, documentId: number, contentHash: string, profile: ReviewEmbeddingProfile): { id: number; indexed: boolean };
  publishReviewEmbeddingIndex(orgId: number, id: number, chunks: ReviewEmbeddingChunkInput[]): boolean;
  failReviewEmbeddingIndex(orgId: number, id: number, errorCode: string): void;
  getReviewEmbeddingIndexStatus(filter: ReviewDocumentFilter, profile: ReviewEmbeddingProfile): {
    documents: ReviewEmbeddingIndexRow[]; totals: Record<ReviewEmbeddingIndexState, number>; totalDocuments: number;
  };
  listReviewEmbeddingCandidates(filter: ReviewDocumentFilter, profile: ReviewEmbeddingProfile): ReviewEmbeddingCandidate[];
  startReviewEmbeddingCall(input: Omit<ReviewEmbeddingCall, "status" | "inputTokens" | "totalTokens" | "estimatedCostUsd" | "errorCode" | "completedAt">): void;
  finishReviewEmbeddingCall(orgId: number, id: string, input: Pick<ReviewEmbeddingCall, "status" | "inputTokens" | "totalTokens" | "estimatedCostUsd" | "errorCode" | "completedAt">): void;
  listReviewEmbeddingCalls(filter: { orgId: number; sourceType: ReviewDocumentSource; providerId: string; model: string; dimension: number; limit?: number; offset?: number }): ReviewEmbeddingCall[];
  listReviewEmbeddingCallsByIds(orgId: number, ids: string[]): ReviewEmbeddingCall[];
}

export interface DataCoverageStore {
  getDataCoverageSnapshot(filter: DataCoverageFilter): DataCoverageSnapshot;
}

export interface ReviewIssueStore {
  saveReviewIssueAnnotations(input: SaveReviewIssueAnnotationsInput): ReviewIssueAnnotationSummary[];
  listReviewIssueAnnotations(filter: ReviewIssueAnnotationFilter): ReviewIssueAnnotationSummary[];
  getReviewIssueAnnotation(id: number, orgId: number): ReviewIssueAnnotation | null;
}

export interface AgentStore {
  createAgentSession(input: CreateAgentSessionInput): AgentSession;
  getAgentSession(id: number, orgId: number): AgentSession | null;
  listAgentSessions(filter: {
    orgId: number;
    userId?: number;
    limit?: number;
    offset?: number;
  }): AgentSession[];
  appendAgentMessage(input: {
    sessionId: number;
    runId?: number | null;
    role: AgentMessage["role"];
    content: string;
  }): AgentMessage;
  listAgentMessages(sessionId: number, limit?: number, offset?: number): AgentMessage[];
  appendAgentSessionItems(sessionId: number, itemJson: string[]): void;
  listAgentSessionItems(sessionId: number, limit?: number): string[];
  popAgentSessionItem(sessionId: number): string | null;
  clearAgentSessionItems(sessionId: number): void;
  createAgentRun(input: CreateAgentRunInput): AgentRun;
  createAgentRunOnce(input: CreateAgentRunInput): { run: AgentRun; created: boolean };
  claimAgentRun(id: number, orgId: number): AgentRun | null;
  getAgentRun(id: number, orgId: number): AgentRun | null;
  listAgentRuns(filter: {
    orgId: number;
    sessionId?: number;
    status?: AgentRunStatus;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }): AgentRun[];
  listAgentRecoveryRunsForJob(jobId: number): {
    run: AgentRun;
    freshnessInput: Record<string, unknown>;
  }[];
  getAgentRecoveryRunForJob(jobId: number): {
    run: AgentRun;
    freshnessInput: Record<string, unknown>;
  } | null;
  updateAgentRun(
    id: number,
    orgId: number,
    input: {
      status?: AgentRunStatus;
      output?: AgentRunOutput | null;
      errorMessage?: string | null;
      completedAt?: string | null;
    },
  ): AgentRun | null;
  appendAgentRunEvent(input: {
    runId: number;
    type: string;
    payload?: Record<string, unknown>;
  }): AgentRunEvent;
  listAgentRunEvents(runId: number, afterSequence?: number, limit?: number): AgentRunEvent[];
  listAgentMeteringEvents(runId: number, offset?: number, limit?: number): AgentRunEvent[];
  createAgentStep(input: {
    runId: number;
    title: string;
  }): AgentStep;
  completeAgentStep(
    id: number,
    status: "completed" | "failed",
    errorMessage?: string | null,
  ): AgentStep | null;
  listAgentSteps(runId: number): AgentStep[];
  createAgentToolCall(input: {
    runId: number;
    stepId?: number | null;
    toolName: AgentToolCall["toolName"];
    arguments: Record<string, unknown>;
  }): AgentToolCall;
  completeAgentToolCall(
    id: number,
    input: {
      status: "completed" | "failed";
      result?: AgentToolCall["result"];
      errorMessage?: string | null;
    },
  ): AgentToolCall | null;
  listAgentToolCalls(runId: number, limit?: number, offset?: number): AgentToolCall[];
  createActionProposal(input: CreateActionProposalInput): ActionProposal;
  getActionProposal(id: number, orgId: number): ActionProposal | null;
  listActionProposals(filter: {
    orgId: number;
    runId?: number;
    status?: ActionProposalStatus;
    limit?: number;
    offset?: number;
  }): ActionProposal[];
  updateActionProposal(
    id: number,
    orgId: number,
    expectedVersion: number,
    input: Partial<Pick<ActionProposal, "status" | "title" | "payload">>,
  ): ActionProposal | null;
  modifyActionProposal(
    id: number,
    orgId: number,
    expectedVersion: number,
    input: {
      userId: number;
      title: string;
      payload: Record<string, unknown>;
      reason?: string;
    },
  ): {
    previous: ActionProposal;
    replacement: ActionProposal;
    approval: ActionApproval;
  } | null;
  recordActionApproval(input: {
    proposalId: number;
    userId: number;
    decision: ActionApproval["decision"];
    modification?: Record<string, unknown> | null;
  }): ActionApproval;
  decideActionProposal(
    id: number,
    orgId: number,
    expectedVersion: number,
    input: {
      userId: number;
      decision: "approved" | "rejected";
      reason?: string;
    },
  ): {
    proposal: ActionProposal;
    approval: ActionApproval;
  } | null;
  listActionApprovals(proposalId: number): ActionApproval[];
  createActionExecution(input: {
    proposalId: number;
    idempotencyKey: string;
  }): ActionExecution;
  beginActionExecution(input: {
    proposalId: number;
    orgId: number;
    expectedVersion: number;
    idempotencyKey: string;
  }): {
    proposal: ActionProposal;
    execution: ActionExecution;
  } | null;
  getActionExecutionByKey(idempotencyKey: string): ActionExecution | null;
  listActionExecutions(proposalId: number): ActionExecution[];
  updateActionExecution(
    id: number,
    input: Pick<ActionExecution, "status"> & {
      result?: Record<string, unknown> | null;
      errorMessage?: string | null;
    },
  ): ActionExecution | null;
  finishActionExecution(input: {
    executionId: number;
    proposalId: number;
    orgId: number;
    expectedVersion: number;
    executionStatus: ActionExecution["status"];
    proposalStatus: ActionProposalStatus;
    result?: Record<string, unknown> | null;
    errorMessage?: string | null;
  }): {
    proposal: ActionProposal;
    execution: ActionExecution;
  } | null;
}

export interface ListingHealthStore {
  upsertProductListingSnapshot(
    input: UpsertProductListingSnapshotInput,
  ): ProductListingSnapshot;
  getProductListingHealth(
    productId: number,
    date?: string,
  ): ProductListingHealthItem | null;
  listProductListingHealth(
    filter?: ListingHealthListFilter,
  ): ProductListingHealthItem[];
}

export interface AdsStore {
  upsertAdDailyMetric(input: UpsertAdDailyMetricInput): AdDailyMetric;
  getAdDailyMetricByIdentity(input: {
    orgId: number;
    date: string;
    campaignId: string;
    adGroupName?: string | null;
    targetText?: string | null;
    searchTerm?: string | null;
  }): AdDailyMetric | null;
  listAdDailyMetrics(filter?: AdsMetricListFilter): AdDailyMetric[];
  getAdsWorkflowSummary(filter?: AdsMetricListFilter): AdsWorkflowSummary;
}

export interface ReviewVocStore {
  upsertProductReview(input: UpsertProductReviewInput): ProductReview;
  upsertProductReviews(inputs: readonly UpsertProductReviewInput[]): void;
  listProductReviews(filter?: ReviewVocListFilter): ProductReview[];
  listProductReviewThemeSamples(
    orgId: number, startDate: string, limit: number,
  ): Array<Pick<ProductReview, "title" | "body" | "rating">>;
  /** Number of stored reviews for one product (SQL COUNT, no paging). */
  countProductReviews(productId: number): number;
  getReviewVocSummary(
    productId: number,
    filter?: ReviewVocListFilter,
  ): ReviewVocSummary | null;
  listReviewVocSummaries(filter?: ReviewVocListFilter): ReviewVocSummary[];
  getProductReviewSyncState(
    productId: number,
    orgId?: number,
  ): ProductReviewSyncState | null;
  upsertProductReviewSyncState(
    input: UpsertProductReviewSyncStateInput,
  ): ProductReviewSyncState;
}

export interface InventoryStore {
  upsertInventorySetting(
    input: UpsertInventoryReplenishmentSettingInput,
  ): InventoryReplenishmentSetting;
  getInventorySetting(productId: number): InventoryReplenishmentSetting | null;
  getInventoryPlan(
    productId: number,
    filter?: InventoryPlanListFilter,
  ): InventoryReplenishmentPlan | null;
  listInventoryPlans(
    filter?: InventoryPlanListFilter,
  ): InventoryReplenishmentPlan[];
}

export interface ProfitStore {
  upsertProfitSetting(
    input: UpsertProductProfitSettingInput,
  ): ProductProfitSetting;
  getProfitSetting(productId: number): ProductProfitSetting | null;
  getProfitPlan(
    productId: number,
    filter?: ProductProfitPlanFilter,
  ): ProductProfitPlan | null;
  listProfitPlans(filter?: ProductProfitPlanFilter): ProductProfitPlan[];
}

export interface RuleStore {
  listAlertRules(filter: AlertRuleListFilter): AlertRule[];
  getAlertRule(orgId: number, ruleId: string): AlertRule | null;
  upsertAlertRuleConfig(input: UpsertAlertRuleConfigInput): AlertRule;
  resetAlertRuleConfig(orgId: number, ruleId: string): AlertRule;
}

export interface DataSourceStore {
  createDataSource(input: CreateDataSourceInput): DataSourceConfig;
  updateDataSource(
    id: number,
    input: UpdateDataSourceInput,
  ): DataSourceConfig | null;
  getDataSource(id: number): DataSourceConfig | null;
  listDataSources(filter?: DataSourceListFilter): DataSourceConfig[];
  createDataSourceSyncRun(
    input: CreateDataSourceSyncRunInput,
  ): DataSourceSyncRun;
  createScheduledDataSourceSyncRuns(
    inputs: readonly (CreateDataSourceSyncRunInput & { idempotencyKey: string })[],
  ): number[];
  markDataSourcesPending(sourceIds: readonly number[]): void;
  getDataSourceSyncRun(id: number, orgId: number): DataSourceSyncRun | null;
  setDataSourceSyncRunExternalRequest(
    id: number,
    orgId: number,
    externalRequestId: string,
  ): DataSourceSyncRun | null;
  setDataSourceSyncRunCheckpoint(
    id: number,
    orgId: number,
    checkpointSummary: string,
  ): DataSourceSyncRun | null;
  finishDataSourceSyncRun(
    id: number,
    input: FinishDataSourceSyncRunInput,
  ): DataSourceSyncRun | null;
  listDataSourceSyncRuns(
    filter: DataSourceSyncRunListFilter,
  ): DataSourceSyncRun[];
  upsertDataSourceDomainHealth(
    input: UpsertDataSourceDomainHealthInput,
  ): DataSourceDomainHealth;
  listDataSourceDomainHealth(
    dataSourceId: number,
    orgId: number,
  ): DataSourceDomainHealth[];
  upsertDataSourceMappingIssue(input: UpsertDataSourceMappingIssueInput): DataSourceMappingIssue;
  upsertDataSourceMappingIssues(
    inputs: readonly UpsertDataSourceMappingIssueInput[],
    ensureActive?: () => void,
  ): void;
  getDataSourceMappingIssue(
    id: number,
    orgId: number,
    dataSourceId: number,
  ): DataSourceMappingIssue | null;
  listDataSourceMappingIssues(filter: DataSourceMappingIssueListFilter): DataSourceMappingIssue[];
  updateDataSourceMappingIssue(
    id: number,
    orgId: number,
    dataSourceId: number,
    input: UpdateDataSourceMappingIssueInput,
  ): DataSourceMappingIssue | null;
  countOpenDataSourceMappingIssues(dataSourceId: number, orgId: number): number;
  createDataSourceOverrideAudit(input: CreateDataSourceOverrideAuditInput): DataSourceOverrideAudit;
  listDataSourceOverrideAudits(filter: DataSourceOverrideAuditListFilter): DataSourceOverrideAudit[];
  getSpApiConnection(dataSourceId: number, orgId: number): SpApiConnectionConfig | null;
  getSpApiSchedulingConnections(sourceIds: readonly number[]): Map<number, {
    orgId: number;
    credentialVersion: number;
    marketplaces: string[];
  }>;
  getSpApiConnectionCredentials(
    dataSourceId: number,
    orgId: number,
  ): import("./data-source-sp-api-store.js").SpApiConnectionCredentials | null;
  markSpApiConnectionTested(dataSourceId: number, orgId: number): boolean;
  replaceSpApiConnection(input: import("./data-source-sp-api-store.js").ReplaceSpApiConnectionInput): SpApiConnectionConfig;
  promoteSpApiSalesTrafficFacts(
    facts: SpApiSalesTrafficFactInput[],
    options?: { ensureActive?: () => void },
  ): SpApiFactPromotionResult;
  promoteSpApiInventoryFacts(
    facts: SpApiInventoryFactInput[],
    options?: { ensureActive?: () => void },
  ): SpApiFactPromotionResult;
  getSpApiSalesTrafficFactForProductDate(
    orgId: number,
    productId: number,
    businessDate: string,
  ): SpApiProductSalesEvidence | null;
}

export interface ReportStore {
  saveDailyReportArchive(input: {
    orgId: number;
    reportDate: string;
    markdown: string;
    coverageStatus: DailyReportCoverageStatus;
    coverage: DailyReportCoverage;
    signalCount: number;
    riskCount: number;
    taskCount: number;
    generatedBy: number | null;
  }): DailyReportArchive;
  getDailyReportArchive(
    orgId: number,
    reportDate: string,
  ): DailyReportArchive | null;
  listDailyReportArchives(filter: {
    orgId: number;
    limit?: number;
    offset?: number;
  }): DailyReportArchive[];
  countDailyReportArchives(orgId: number): number;
  savePeriodReportArchive(input: {
    orgId: number;
    period: WorkflowReportPeriod;
    startDate: string;
    endDate: string;
    markdown: string;
    coverageStatus: DailyReportCoverageStatus;
    coverage: PeriodReportCoverage;
    salesMarketplaceCount: number;
    insightCount: number;
    completedTaskCount: number;
    generatedBy: number | null;
  }): PeriodReportArchive;
  getPeriodReportArchive(
    orgId: number,
    period: WorkflowReportPeriod,
    endDate: string,
  ): PeriodReportArchive | null;
  listPeriodReportArchives(filter: {
    orgId: number;
    period?: WorkflowReportPeriod;
    limit?: number;
    offset?: number;
  }): PeriodReportArchive[];
  countPeriodReportArchives(
    orgId: number,
    period?: WorkflowReportPeriod,
  ): number;
}

export interface TaskStore {
  createTask(
    input: Omit<CreateTaskInput, "taskType"> & { taskType: Task["taskType"] },
  ): Task;
  updateTask(
    id: number,
    input: Partial<{
      title: string;
      description: string;
      priority: Task["priority"];
      status: Task["status"];
      assigneeId: number | null;
      dueDate: string | null;
      actionTaken: string | null;
      resultBeforeJson: string | null;
      resultAfterJson: string | null;
      reviewNote: string | null;
      reviewResult: Task["reviewResult"] | null;
    }>,
  ): Task;
  submitTaskForReview(id: number, input: TaskExecutionInput): Task;
  reviewTask(
    id: number,
    input: {
      reviewResult: NonNullable<Task["reviewResult"]>;
      reviewNote?: string | null;
    },
  ): Task;
  getTask(id: number): Task | null;
  listTasks(filter?: {
    orgId?: number;
    sourceType?: Task["sourceType"];
    sourceId?: string;
    status?: Task["status"];
    statusIn?: Task["status"][];
    assigneeId?: number;
    relatedAsin?: string;
    priority?: Task["priority"];
    limit?: number;
    offset?: number;
  }): Task[];
  addTaskNote(input: {
    taskId: number;
    authorId?: number | null;
    body: string;
  }): TaskNote;
  listTaskNotes(taskId: number): TaskNote[];
  transitionTaskStatus(id: number, nextStatus: Task["status"]): Task | null;
  linkEventToTask(eventId: string, taskId: number): InsightEventTaskLink;
  listTasksForEvent(eventId: string, orgId?: number): Task[];
  listEventsForTask(taskId: number): InsightEventTaskLink[];
}

export interface SopStore {
  createSop(input: CreateSopInput): Sop;
  updateSop(
    id: number,
    input: Partial<{
      title: string;
      bodyMd: string;
      category: Sop["category"];
      status: Sop["status"];
      tags: string[];
    }>,
  ): Sop;
    getSop(id: number): Sop | null;
    countSops(filter?: {
      orgId?: number;
      status?: Sop["status"];
      category?: Sop["category"];
      q?: string;
    }): number;
    listSops(filter?: {
    orgId?: number;
    status?: Sop["status"];
    category?: Sop["category"];
    q?: string;
    limit?: number;
    offset?: number;
  }): Sop[];
  publishSop(id: number): Sop;
  archiveSop(id: number): Sop;
}

export interface IdentityStore {
  createOrganization(input: { name: string; plan?: string }): Organization;
  listOrganizations(): Organization[];
  getOrganization(id: number): Organization | null;
  createUser(input: {
    orgId: number;
    username: string;
    password: string;
    role: UserRole;
    displayName?: string | null;
    email?: string | null;
    passwordAlgo?: string;
  }): User;
  replaceBootstrapAdmin(input: {
    userId: number;
    username: string;
    password: string;
    displayName?: string | null;
    email?: string | null;
  }): User;
  updateUser(id: number, input: {
    role?: UserRole;
    displayName?: string | null;
    email?: string | null;
    status?: User["status"];
    password?: string;
  }): User | null;
  listUsers(): User[];
  getUser(id: number): User | null;
  getUserByUsername(username: string): User | null;
  verifyUserCredentials(username: string, password: string): User | null;
  recordUserLogin(userId: number): void;
  createSession(input: {
    userId: number;
    expiresAt: string;
    ip?: string | null;
    userAgent?: string | null;
  }): { token: string; session: Session };
  findSessionByToken(token: string): Session | null;
  revokeSession(sessionId: string): void;
  purgeExpiredSessions(): number;
}

export interface Store
  extends
    MonitorStore,
    CategorySnapshotStore,
    BsrStore,
    InsightEventStore,
    KeywordSnapshotStore,
    CompetitorStore,
    NotificationStore,
    OperationalStore,
    DashboardStore,
    QueueStore,
    WorkerStore,
    ProductActivityStore,
    ProductStore,
    CommerceStoreStore,
    PromotionStore,
    AiRunStore,
    AgentStore,
    ReviewDocumentStore,
    DataCoverageStore,
    ReviewIssueStore,
    ReviewEmbeddingStore,
    ListingHealthStore,
    AdsStore,
    ReviewVocStore,
    InventoryStore,
    ProfitStore,
    RuleStore,
    DataSourceStore,
    ReportStore,
    TaskStore,
    SopStore,
    IdentityStore {
  agentOs: AgentOsPersistenceAdapter;
  agentOsIntelligence: IntelligencePersistenceAdapter;
  agentOsActionExecutions: ActionExecutionPersistenceAdapter;
  reset(): void;
  /**
   * Run work inside a SAVEPOINT and optionally verify an ownership guard both
   * before the work starts and immediately before the SAVEPOINT is released.
   * The latter keeps a worker lease loss from committing partially-written
   * business facts.
   */
  runInTransaction(work: () => void, ensureActive?: () => void): void;
  getCategoryDetail(
    categoryId: number,
    date: string,
    orgId?: number,
  ): {
    category: CategoryMonitor | null;
    snapshots: BestsellerRankSnapshot[];
    brandMatrix: BrandMatrixSnapshot[];
    signals: CategorySignalLog[];
    report: string;
    yesterdayKpiSnapshot: CategoryDailyKpiSnapshot | null;
  };
  getCategoryDiff(
    categoryId: number,
    date: string,
    compareDate: string,
    orgId?: number,
  ): CategorySnapshotDiffResponse;
  getKeywordDetail(
    keywordId: number,
    date: string,
    orgId?: number,
  ): {
    keyword: KeywordMonitor | null;
    snapshots: SerpSnapshot[];
    changes: DailyChange[];
    alerts: AlertLog[];
    /** Per-page SERP headers captured for this keyword/date (market size). */
    serpSummaries: KeywordSerpSummary[];
  };
  getKeywordRankMatrix(
    organizationId: number,
    requestedDate: string,
  ): KeywordRankMatrixResponse;
}
