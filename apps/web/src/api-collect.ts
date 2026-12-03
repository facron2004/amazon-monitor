import type {
  CollectDurationTrendResponse,
  CollectJob,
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
import { request } from "./api-base";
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
}

export const collectApi = {
  run: (payload: CollectorRunPayload = {}) =>
    request<CollectJob[]>("/collectors/run", {
      method: "POST",
      body: JSON.stringify(payload)
    }),
  collectJob: (id: number) => request<CollectJob>(`/collectors/jobs/${id}`),
  listJobs: (limit = 50, offset = 0) => request<CollectJob[]>(`/collectors/jobs?limit=${limit}&offset=${offset}`),
  listLogs: (limit = 50, offset = 0) => request<CollectTaskLog[]>(`/collectors/logs?limit=${limit}&offset=${offset}`),
  listLogsPage: (limit = 50, offset = 0) =>
    request<CollectTaskLogListResponse>(`/collectors/logs/page?limit=${limit}&offset=${offset}`),
  fetchFreshness: () => request<CollectionFreshness[]>("/collectors/freshness"),
  fetchQueueStats: () => request<QueueStats>("/collectors/queue-stats"),
  browserPool: () => request<BrowserPoolStats>("/collectors/browser-pool"),
  detailCache: () => request<DetailCacheStats>("/collectors/detail-cache"),
  throughput: (days = 7) => request<CollectorThroughputResponse>(`/collectors/throughput?days=${days}`),
  queueSummary: () => request<CollectorQueueSummaryResponse>("/collectors/queue-summary"),
  alerts: () => request<CollectorAlertsResponse>("/collectors/alerts"),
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
  fetchWorkerStatus: () => request<WorkerStatus>("/collectors/worker-status"),
  restartWorker: () => request<{ started: boolean; pid: number | null }>("/collectors/worker-restart", { method: "POST" })
};
