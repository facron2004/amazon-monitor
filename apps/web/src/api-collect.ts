import type {
  CollectDurationTrendResponse,
  CollectJob,
  CollectorJobPage,
  ReviewCriticalPassStatsResponse,
  BsrQualitySummaryResponse,
  BsrQualityIssuesResponse,
  KeywordCoverageSummaryResponse,
  KeywordSerpCoverageResponse,
  CollectFailureSummaryResponse,
  CollectTaskLog,
  CollectTaskLogListResponse,
  CollectionFreshness,
  QueueStats,
  WorkerStatus
} from "@amazon-monitor/shared";
import { clearRequestCache, request } from "./api-base";
import type {
  BrowserPoolStats,
  CollectorAlertsResponse,
  CollectorOverviewResponse,
  CollectorLimitsResponse,
  CollectorQueueSummaryResponse,
  CollectorThroughputResponse,
  DetailCacheStats,
  DetailRetryStatesResponse
} from "./api-types";

export type CollectorRunTaskType = "all" | "keyword" | "category" | "review_voc" | "competitor_voc";

export interface CollectorRunPayload {
  taskType?: CollectorRunTaskType;
  targetId?: number;
  date?: string;
  forceRefresh?: boolean;
  /** Required by the API when `date` is before today. */
  confirmHistoricalDate?: boolean;
}

export type { CollectorJobPage } from "@amazon-monitor/shared";

export interface CollectorJobPageQuery {
  limit?: number;
  offset?: number;
  status?: CollectJob["status"];
  taskType?: CollectJob["taskType"];
  query?: string;
  sort?: "newest" | "oldest" | "failures";
  include?: "targets";
}

let pollSequence = 0;
function pollingUrl(path: string): string {
  const separator = path.includes("?") ? "&" : "?";
  pollSequence += 1;
  return `${path}${separator}poll=${Date.now()}-${pollSequence}`;
}

async function pollRequest<T>(path: string): Promise<T> {
  const url = pollingUrl(path);
  try {
    return await request<T>(url, { cache: "no-store" });
  } finally {
    // The unique URL bypasses api-base's cache, but it still stores the response
    // under that URL. Remove exactly this one so long polls cannot grow the map.
    clearRequestCache(url);
  }
}

export const collectApi = {
  run: (payload: CollectorRunPayload = {}) =>
    request<CollectJob[]>("/collectors/run", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  // Poll endpoints bypass both the browser cache and api-base's 8 s GET map.
  // A changing query key is required for the latter; `cache: "no-store"` alone
  // would still return the previous in-flight/response-cache entry.
  collectJob: (id: number) => pollRequest<CollectJob>(`/collectors/jobs/${id}`),
  listJobs: (limit = 50, offset = 0) => request<CollectJob[]>(`/collectors/jobs?limit=${limit}&offset=${offset}`),
  listJobsPage: (input: CollectorJobPageQuery = {}) => {
    const params = new URLSearchParams();
    params.set("limit", String(input.limit ?? 50));
    params.set("offset", String(input.offset ?? 0));
    for (const key of ["status", "taskType", "query", "sort", "include"] as const) {
      const value = input[key];
      if (value !== undefined && value !== "") params.set(key, String(value));
    }
    return request<CollectorJobPage>(`/collectors/jobs/page?${params.toString()}`);
  },
  cancelJob: (id: number) => request<{ job: CollectJob; message: string }>(`/collectors/jobs/${id}/cancel`, { method: "POST" }),
  retryJob: (id: number) => request<{ job: CollectJob; message: string }>(`/collectors/jobs/${id}/retry`, { method: "POST" }),
  listLogs: (limit = 50, offset = 0) => request<CollectTaskLog[]>(`/collectors/logs?limit=${limit}&offset=${offset}`),
  listLogsPage: (limit = 50, offset = 0) =>
    request<CollectTaskLogListResponse>(`/collectors/logs/page?limit=${limit}&offset=${offset}`),
  fetchFreshness: () => request<CollectionFreshness[]>("/collectors/freshness"),
  fetchQueueStats: () => pollRequest<QueueStats>("/collectors/queue-stats"),
  browserPool: () => request<BrowserPoolStats>("/collectors/browser-pool"),
  detailCache: () => request<DetailCacheStats>("/collectors/detail-cache"),
  throughput: (days = 7) => request<CollectorThroughputResponse>(`/collectors/throughput?days=${days}`),
  queueSummary: () => request<CollectorQueueSummaryResponse>("/collectors/queue-summary"),
  alerts: (includeReadouts = false) =>
    request<CollectorAlertsResponse>(includeReadouts ? "/collectors/alerts?include=readouts" : "/collectors/alerts"),
  overview: () => request<CollectorOverviewResponse>("/collectors/overview"),
  limits: () => request<CollectorLimitsResponse>("/collectors/limits"),
  bsrQualitySummary: (days = 7) => request<BsrQualitySummaryResponse>(`/collectors/bsr-quality-summary?days=${days}`),
  bsrQualityIssues: (days = 7) => request<BsrQualityIssuesResponse>(`/collectors/bsr-quality-issues?days=${days}`),
  pruneScreenshots: (days = 14) =>
    request<{ days: number; deleted: number; freedBytes: number }>(`/collectors/screenshots/prune?days=${days}`, {
      method: "POST"
    }),
  pruneTaskLogs: (days = 90) =>
    request<{ days: number; deleted: number }>(`/collectors/task-logs/prune?days=${days}`, { method: "POST" }),
  keywordCoverage: (days = 7) => request<KeywordCoverageSummaryResponse>(`/collectors/keyword-coverage?days=${days}`),
  keywordSerpCoverage: (days = 7) =>
    request<KeywordSerpCoverageResponse>(`/collectors/keyword-serp-coverage?days=${days}`),
  failureSummary: (days = 7) =>
    request<CollectFailureSummaryResponse>(`/collectors/failure-summary?days=${days}`),
  reviewCriticalStats: (days = 30) =>
    request<ReviewCriticalPassStatsResponse>(`/collectors/review-critical-stats?days=${days}`),
  durationTrend: (days = 7) => request<CollectDurationTrendResponse>(`/collectors/duration-trend?days=${days}`),
  releaseDetailRetry: (asin: string, marketplace: string) =>
    request<void>(`/collectors/detail-retries/${encodeURIComponent(asin)}?marketplace=${encodeURIComponent(marketplace)}`, {
      method: "DELETE"
    }),
  detailRetries: (options: { limit?: number; coolingDownOnly?: boolean } = {}) => {
    const params = new URLSearchParams();
    params.set("limit", String(options.limit ?? 20));
    if (options.coolingDownOnly) params.set("coolingDownOnly", "true");
    return request<DetailRetryStatesResponse>(`/collectors/detail-retries?${params.toString()}`);
  },
  fetchWorkerStatus: () => pollRequest<WorkerStatus>("/collectors/worker-status"),
  restartWorker: () => request<{ started: boolean; pid: number | null; mode?: "in_process" | "detached"; workerId?: string | null; interruptedJobIds?: number[] }>("/collectors/worker-restart", { method: "POST" })
};
