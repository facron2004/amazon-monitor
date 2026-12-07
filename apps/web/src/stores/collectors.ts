import { computed, ref } from "vue";
import { defineStore } from "pinia";
import type {
  CollectDurationTrendPoint,
  DetailRetryState,
  ReviewCriticalPassStat,
  CollectFailureSummary,
  BsrQualitySummaryResponse,
  BsrQualityIssueRow,
  KeywordCoverageSummaryResponse,
  KeywordSerpCoverageResponse,
  CollectJob,
  CollectorTargetCatalog,
  CollectTaskLog,
  CollectionFreshness,
  QueueStats,
  WorkerStatus
} from "@amazon-monitor/shared";
import type {
  BrowserPoolStats,
  CollectorAlertReadouts,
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

export type CollectorJobStatusFilter = CollectJob["status"] | "all";
export type CollectorTaskTypeFilter = CollectJob["taskType"] | "all";
export type CollectorJobSort = "newest" | "oldest" | "failures";

export const useCollectorsStore = defineStore("collectors", () => {
  const jobs = ref<CollectJob[]>([]);
  const jobsTotal = ref(0);
  const jobsLimit = ref(50);
  const jobsOffset = ref(0);
  const jobActionBusyId = ref<number | null>(null);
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
  const keywords = ref<CollectorTargetCatalog["keywords"]>([]);
  const categories = ref<CollectorTargetCatalog["categories"]>([]);
  const products = ref<CollectorTargetCatalog["products"]>([]);
  let jobsRequestSequence = 0;
  let refreshPromise: Promise<void> | null = null;
  let runPromise: Promise<CollectJob[]> | null = null;

  // Filtering, sorting and pagination are performed by the API. The old client
  // filtered only the first 200 rows and hid older failures from the operator.
  const filteredJobs = computed(() => jobs.value);

  const failedJobs = computed(() => jobs.value.filter((job) => job.status === "failed"));
  const failedJobCount = computed(() => queueSummary.value?.totals.failed ?? failedJobs.value.length);
  const logsCurrentPage = computed(() => Math.floor(logsOffset.value / logsLimit.value) + 1);
  const logsPageCount = computed(() => Math.max(1, Math.ceil(logsTotal.value / logsLimit.value)));
  const jobsPageCount = computed(() => Math.max(1, Math.ceil(jobsTotal.value / jobsLimit.value)));

  async function fetchJobsPage(): Promise<void> {
    const sequence = ++jobsRequestSequence;
    try {
      const response = await collectApi.listJobsPage({
        limit: jobsLimit.value,
        offset: jobsOffset.value,
        status: statusFilter.value === "all" ? undefined : statusFilter.value,
        taskType: taskTypeFilter.value === "all" ? undefined : taskTypeFilter.value,
        query: query.value.trim() || undefined,
        sort: sort.value,
        include: "targets"
      });
      if (sequence !== jobsRequestSequence) return;
      jobs.value = response.jobs;
      jobsTotal.value = response.total;
      jobsLimit.value = response.limit;
      jobsOffset.value = response.offset;

      const targets = response.targets ?? await loadTargets();
      if (sequence !== jobsRequestSequence) return;
      keywords.value = targets.keywords;
      categories.value = targets.categories;
      products.value = targets.products;
    } catch (cause) {
      if (sequence === jobsRequestSequence) throw cause;
    }
  }

  async function goToJobsPage(page: number): Promise<void> {
    jobsOffset.value = Math.max(0, Math.min(page, jobsPageCount.value) - 1) * jobsLimit.value;
    try {
      await fetchJobsPage();
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      throw cause;
    }
  }

  async function mutateJob(id: number, action: "cancel" | "retry"): Promise<CollectJob> {
    if (jobActionBusyId.value !== null) throw new Error("另一个队列操作仍在执行");
    jobActionBusyId.value = id;
    error.value = null;
    try {
      const result = action === "cancel" ? await collectApi.cancelJob(id) : await collectApi.retryJob(id);
      await goToJobsPage(Math.floor(jobsOffset.value / jobsLimit.value) + 1);
      return result.job;
    } catch (cause) {
      error.value = cause instanceof Error ? cause.message : String(cause);
      throw cause;
    } finally {
      jobActionBusyId.value = null;
    }
  }

  function cancelJob(id: number): Promise<CollectJob> { return mutateJob(id, "cancel"); }
  function retryJob(id: number): Promise<CollectJob> { return mutateJob(id, "retry"); }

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
      const jobsRequest = fetchJobsPage();
      const logsRequest = collectApi.listLogsPage(logsLimit.value, logsOffset.value);
      const freshnessRequest = collectApi.fetchFreshness();
      const alertsRequest = collectApi.alerts(true);
      const failureWindow = failureDays.value;
      function readout<K extends keyof CollectorAlertReadouts>(key: K, load: () => Promise<CollectorAlertReadouts[K]>) {
        return alertsRequest.then((response) => response.readouts?.[key] ?? load(), () => load());
      }

      const [nextJobs, nextLogs, nextFreshness, nextReviewStats, nextFailures, nextDetailRetries, nextBrowserPool, nextDetailCache, nextThroughput, nextQueueSummary, nextLimits, nextAlerts, nextBsrQuality, nextBsrIssues, nextKeywordCoverage, nextSerpCoverage, nextQueueStats, nextWorkerStatus] = await Promise.allSettled([
        jobsRequest,
        logsRequest,
        freshnessRequest,
        readout("reviewCriticalStats", () => collectApi.reviewCriticalStats(30)),
        failureWindow === 7 ? readout("failureSummary", () => collectApi.failureSummary(7)) : collectApi.failureSummary(failureWindow),
        collectApi.detailRetries({ limit: 20 }),
        collectApi.browserPool(),
        readout("detailCache", () => collectApi.detailCache()),
        collectApi.throughput(7),
        readout("queueSummary", () => collectApi.queueSummary()),
        collectApi.limits(),
        alertsRequest,
        readout("bsrQuality", () => collectApi.bsrQualitySummary(7)),
        collectApi.bsrQualityIssues(7),
        readout("keywordCoverage", () => collectApi.keywordCoverage(7)),
        readout("keywordSerpCoverage", () => collectApi.keywordSerpCoverage(7)),
        collectApi.fetchQueueStats(),
        collectApi.fetchWorkerStatus()
      ]);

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
      alerts.value = nextAlerts.status === "fulfilled"
        ? { alerts: nextAlerts.value.alerts, generatedAt: nextAlerts.value.generatedAt }
        : null;
      bsrQuality.value = nextBsrQuality.status === "fulfilled" ? nextBsrQuality.value : null;
      bsrQualityIssues.value = nextBsrIssues.status === "fulfilled" ? nextBsrIssues.value.rows : [];
      keywordCoverage.value = nextKeywordCoverage.status === "fulfilled" ? nextKeywordCoverage.value : null;
      keywordSerpCoverage.value = nextSerpCoverage.status === "fulfilled" ? nextSerpCoverage.value : null;
      if (nextQueueStats.status === "fulfilled") queueStats.value = nextQueueStats.value;
      if (nextWorkerStatus.status === "fulfilled") workerStatus.value = nextWorkerStatus.value;

      const failures = [nextJobs, nextLogs, nextFreshness, nextReviewStats, nextFailures, nextDetailRetries, nextBrowserPool, nextDetailCache, nextThroughput, nextQueueSummary, nextLimits, nextAlerts, nextBsrQuality, nextBsrIssues, nextKeywordCoverage, nextSerpCoverage, nextQueueStats, nextWorkerStatus]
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

  async function loadTargets(): Promise<CollectorTargetCatalog> {
    const [nextKeywords, nextCategories, nextProducts] = await Promise.all([
      keywordApi.keywords(),
      categoryApi.categories(),
      productApi.listProducts({ status: "active", limit: 1000 })
    ]);
    return { keywords: nextKeywords, categories: nextCategories, products: nextProducts };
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
    jobsTotal,
    jobsLimit,
    jobsOffset,
    jobsPageCount,
    jobActionBusyId,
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
    failedJobCount,
    logsCurrentPage,
    logsPageCount,
    fetchCenter,
    runCollection,
    restartWorker,
    goToJobsPage,
    cancelJob,
    retryJob,
    goToLogsPage,
    loadDurationTrend,
    loadDetailRetries,
    loadReviewCriticalStats,
    loadFailureSummary,
    clearFilters
  };
});
