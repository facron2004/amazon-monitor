import { computed, ref } from "vue";
import { defineStore } from "pinia";
import type {
  CategoryMonitor,
  CollectDurationTrendPoint,
  DetailRetryState,
  ReviewCriticalPassStat,
  CollectFailureSummary,
  BsrQualitySummaryResponse,
  BsrQualityIssueRow,
  KeywordCoverageSummaryResponse,
  KeywordSerpCoverageResponse,
  CollectJob,
  CollectTaskLog,
  CollectionFreshness,
  KeywordMonitor,
  OwnedProductListItem,
  QueueStats,
  WorkerStatus
} from "@amazon-monitor/shared";
import type {
  BrowserPoolStats,
  CollectorAlertsResponse,
  CollectorLimitsResponse,
  CollectorQueueSummaryResponse,
  CollectorThroughputResponse,
  DetailCacheStats
} from "../api-types";
import { clearRequestCache } from "../api-base";
import { categoryApi } from "../api-categories";
import { collectApi, type CollectorRunPayload } from "../api-collect";
import { keywordApi } from "../api-keywords";
import { productApi } from "../api-products";
import { collectorTargetLabel, type CollectorCatalog } from "../utils/collector-display";

export type CollectorJobStatusFilter = CollectJob["status"] | "all";
export type CollectorTaskTypeFilter = CollectJob["taskType"] | "all";
export type CollectorJobSort = "newest" | "oldest" | "failures";

export const useCollectorsStore = defineStore("collectors", () => {
  const jobs = ref<CollectJob[]>([]);
  const logs = ref<CollectTaskLog[]>([]);
  const durationTrend = ref<CollectDurationTrendPoint[]>([]);
  const detailRetries = ref<DetailRetryState[]>([]);
  const reviewCriticalStats = ref<ReviewCriticalPassStat[]>([]);
  const failureSummary = ref<CollectFailureSummary | null>(null);
  const failureDays = ref(7);
  const browserPoolStats = ref<BrowserPoolStats | null>(null);
  const detailCache = ref<DetailCacheStats | null>(null);
  const throughput = ref<CollectorThroughputResponse | null>(null);
  const queueSummary = ref<CollectorQueueSummaryResponse | null>(null);
  const limits = ref<CollectorLimitsResponse | null>(null);
  const alerts = ref<CollectorAlertsResponse | null>(null);
  const bsrQuality = ref<BsrQualitySummaryResponse | null>(null);
  const bsrQualityIssues = ref<BsrQualityIssueRow[]>([]);
  const keywordCoverage = ref<KeywordCoverageSummaryResponse | null>(null);
  const keywordSerpCoverage = ref<KeywordSerpCoverageResponse | null>(null);
  const logsTotal = ref(0);
  const logsLimit = ref(50);
  const logsOffset = ref(0);
  const freshness = ref<CollectionFreshness[]>([]);
  const queueStats = ref<QueueStats | null>(null);
  const workerStatus = ref<WorkerStatus | null>(null);
  const taskTypeFilter = ref<CollectorTaskTypeFilter>("all");
  const statusFilter = ref<CollectorJobStatusFilter>("all");
  const sort = ref<CollectorJobSort>("newest");
  const query = ref("");
  const loading = ref(false);
  const refreshing = ref(false);
  const logsLoading = ref(false);
  const running = ref(false);
  const error = ref<string | null>(null);
  const loadedAt = ref<string | null>(null);
  const refreshFailed = ref(false);
  const keywords = ref<KeywordMonitor[]>([]);
  const categories = ref<CategoryMonitor[]>([]);
  const products = ref<OwnedProductListItem[]>([]);
  let refreshPromise: Promise<void> | null = null;
  let runPromise: Promise<CollectJob[]> | null = null;

  const filteredJobs = computed(() => {
    const normalizedQuery = query.value.trim().toLowerCase();
    const catalog: CollectorCatalog = {
      keywords: keywords.value,
      categories: categories.value,
      products: products.value
    };
    const filtered = jobs.value.filter((job) => {
      if (taskTypeFilter.value !== "all" && job.taskType !== taskTypeFilter.value) return false;
      if (statusFilter.value !== "all" && job.status !== statusFilter.value) return false;
      if (!normalizedQuery) return true;
      // 搜索框承诺「任务 ID、目标或错误」：目标必须解析成名称（关键词文本、
      // 类目名、SKU），否则按数字 targetId 匹配永远搜不到。
      const target = collectorTargetLabel(job, catalog);
      return [job.id, job.targetId, job.date, job.errorMessage, target.label, target.detail]
        .some((value) => String(value ?? "").toLowerCase().includes(normalizedQuery));
    });
    return [...filtered].sort((left, right) => {
      if (sort.value === "oldest") return left.id - right.id;
      if (sort.value === "failures") {
        const failureDifference = Number(right.status === "failed") - Number(left.status === "failed");
        return failureDifference || right.id - left.id;
      }
      return right.id - left.id;
    });
  });

  const failedJobs = computed(() => jobs.value.filter((job) => job.status === "failed"));
  const logsCurrentPage = computed(() => Math.floor(logsOffset.value / logsLimit.value) + 1);
  const logsPageCount = computed(() => Math.max(1, Math.ceil(logsTotal.value / logsLimit.value)));

  async function fetchCenter(): Promise<void> {
    if (refreshPromise) return refreshPromise;
    const initialLoad = loadedAt.value === null && jobs.value.length === 0 && logs.value.length === 0;
    loading.value = initialLoad;
    refreshing.value = true;
    error.value = null;
    refreshFailed.value = false;
    refreshPromise = loadCenter(initialLoad).finally(() => {
      refreshPromise = null;
      loading.value = false;
      refreshing.value = false;
    });
    return refreshPromise;
  }

  async function loadCenter(initialLoad: boolean): Promise<void> {
    try {
      const [nextJobs, nextLogs, nextFreshness, nextReviewStats, nextFailures, nextDetailRetries, nextBrowserPool, nextDetailCache, nextThroughput, nextQueueSummary, nextLimits, nextAlerts, nextBsrQuality, nextBsrIssues, nextKeywordCoverage, nextSerpCoverage, nextQueueStats, nextWorkerStatus, nextTargets] = await Promise.allSettled([
        collectApi.listJobs(200, 0),
        collectApi.listLogsPage(logsLimit.value, logsOffset.value),
        collectApi.fetchFreshness(),
        collectApi.reviewCriticalStats(30),
        collectApi.failureSummary(failureDays.value),
        collectApi.detailRetries({ limit: 20 }),
        collectApi.browserPool(),
        collectApi.detailCache(),
        collectApi.throughput(7),
        collectApi.queueSummary(),
        collectApi.limits(),
        collectApi.alerts(),
        collectApi.bsrQualitySummary(7),
        collectApi.bsrQualityIssues(7),
        collectApi.keywordCoverage(7),
        collectApi.keywordSerpCoverage(7),
        collectApi.fetchQueueStats(),
        collectApi.fetchWorkerStatus(),
        loadTargets()
      ]);

      if (nextJobs.status === "fulfilled") jobs.value = nextJobs.value;
      if (nextLogs.status === "fulfilled") {
        logs.value = nextLogs.value.logs;
        logsTotal.value = nextLogs.value.total;
        logsOffset.value = nextLogs.value.offset;
      }
      if (nextFreshness.status === "fulfilled") freshness.value = nextFreshness.value;
      reviewCriticalStats.value = nextReviewStats.status === "fulfilled" ? nextReviewStats.value.stats : [];
      failureSummary.value = nextFailures.status === "fulfilled" ? nextFailures.value : null;
      if (nextDetailRetries.status === "fulfilled") detailRetries.value = nextDetailRetries.value.states;
      browserPoolStats.value = nextBrowserPool.status === "fulfilled" ? nextBrowserPool.value : null;
      detailCache.value = nextDetailCache.status === "fulfilled" ? nextDetailCache.value : null;
      throughput.value = nextThroughput.status === "fulfilled" ? nextThroughput.value : null;
      queueSummary.value = nextQueueSummary.status === "fulfilled" ? nextQueueSummary.value : null;
      limits.value = nextLimits.status === "fulfilled" ? nextLimits.value : null;
      alerts.value = nextAlerts.status === "fulfilled" ? nextAlerts.value : null;
      bsrQuality.value = nextBsrQuality.status === "fulfilled" ? nextBsrQuality.value : null;
      bsrQualityIssues.value = nextBsrIssues.status === "fulfilled" ? nextBsrIssues.value.rows : [];
      keywordCoverage.value = nextKeywordCoverage.status === "fulfilled" ? nextKeywordCoverage.value : null;
      keywordSerpCoverage.value = nextSerpCoverage.status === "fulfilled" ? nextSerpCoverage.value : null;
      if (nextQueueStats.status === "fulfilled") queueStats.value = nextQueueStats.value;
      if (nextWorkerStatus.status === "fulfilled") workerStatus.value = nextWorkerStatus.value;

      const failures = [nextJobs, nextLogs, nextFreshness, nextReviewStats, nextFailures, nextDetailRetries, nextBrowserPool, nextDetailCache, nextThroughput, nextQueueSummary, nextLimits, nextAlerts, nextBsrQuality, nextBsrIssues, nextKeywordCoverage, nextSerpCoverage, nextQueueStats, nextWorkerStatus, nextTargets]
        .filter((item) => item.status === "rejected");
      if (failures.length > 0) {
        const first = failures[0] as PromiseRejectedResult;
        error.value = first.reason instanceof Error ? first.reason.message : String(first.reason);
        refreshFailed.value = true;
      }
      loadedAt.value = new Date().toISOString();
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      refreshFailed.value = true;
      if (initialLoad) loadedAt.value = null;
      throw cause;
    }
  }

  async function loadTargets(): Promise<void> {
    const [nextKeywords, nextCategories, nextProducts] = await Promise.all([
      keywordApi.keywords(),
      categoryApi.categories(),
      productApi.listProducts({ status: "active", limit: 1000 })
    ]);
    keywords.value = nextKeywords;
    categories.value = nextCategories;
    products.value = nextProducts;
  }

  async function restartWorker(): Promise<void> {
    error.value = null;
    try {
      await collectApi.restartWorker();
      await fetchCenter();
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      throw cause;
    }
  }

  async function goToLogsPage(page: number): Promise<void> {
    const nextPage = Math.min(Math.max(1, page), logsPageCount.value);
    logsLoading.value = true;
    error.value = null;
    try {
      const response = await collectApi.listLogsPage(
        logsLimit.value,
        (nextPage - 1) * logsLimit.value
      );
      logs.value = response.logs;
      logsTotal.value = response.total;
      logsOffset.value = response.offset;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      throw cause;
    } finally {
      logsLoading.value = false;
    }
  }

  async function runCollection(payload: CollectorRunPayload): Promise<CollectJob[]> {
    if (runPromise) return runPromise;
    running.value = true;
    error.value = null;
    runPromise = collectApi.run(payload)
      .then(async (queued) => {
        clearRequestCache();
        await fetchCenter();
        return queued;
      })
      .catch((cause: unknown) => {
        error.value = cause instanceof Error ? cause.message : String(cause);
        throw cause;
      })
      .finally(() => {
        runPromise = null;
        running.value = false;
      });
    return runPromise;
  }

  function clearFilters(): void {
    taskTypeFilter.value = "all";
    statusFilter.value = "all";
    sort.value = "newest";
    query.value = "";
  }

  async function loadFailureSummary(days = failureDays.value): Promise<void> {
    failureDays.value = days;
    try {
      const response = await collectApi.failureSummary(days);
      failureSummary.value = response;
    } catch {
      // Secondary readout: keep the collectors view usable without it.
      failureSummary.value = null;
    }
  }

  async function loadReviewCriticalStats(): Promise<void> {
    try {
      const response = await collectApi.reviewCriticalStats(30);
      reviewCriticalStats.value = response.stats;
    } catch {
      // Secondary readout: keep the collectors view usable without it.
      reviewCriticalStats.value = [];
    }
  }

  async function loadDetailRetries(): Promise<void> {
    try {
      const response = await collectApi.detailRetries({ limit: 20 });
      detailRetries.value = response.states;
    } catch {
      // Secondary readout: a failed fetch must not break the collectors view.
      detailRetries.value = [];
    }
  }

  async function loadDurationTrend(days = 7): Promise<void> {
    try {
      const response = await collectApi.durationTrend(days);
      durationTrend.value = response.points;
    } catch {
      // The trend is a secondary readout: a failed fetch must not break the logs view.
      durationTrend.value = [];
    }
  }


  return {
    jobs,
    logs,
    durationTrend,
    detailRetries,
    browserPoolStats,
    detailCache,
    throughput,
    queueSummary,
    limits,
    alerts,
    bsrQuality,
    bsrQualityIssues,
    keywordCoverage,
    keywordSerpCoverage,
    reviewCriticalStats,
    failureSummary,
    failureDays,
    logsTotal,
    logsLimit,
    logsOffset,
    freshness,
    queueStats,
    workerStatus,
    taskTypeFilter,
    statusFilter,
    sort,
    query,
    loading,
    refreshing,
    logsLoading,
    running,
    error,
    loadedAt,
    refreshFailed,
    keywords,
    categories,
    products,
    filteredJobs,
    failedJobs,
    logsCurrentPage,
    logsPageCount,
    fetchCenter,
    runCollection,
    restartWorker,
    goToLogsPage,
    loadDurationTrend,
    loadDetailRetries,
    loadReviewCriticalStats,
    loadFailureSummary,
    clearFilters
  };
});
