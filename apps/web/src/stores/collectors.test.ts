import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectJob, CollectorJobPage } from "@amazon-monitor/shared";
import { createPinia, setActivePinia } from "pinia";
import { categoryApi } from "../api-categories";
import { collectApi } from "../api-collect";
import { keywordApi } from "../api-keywords";
import { productApi } from "../api-products";
import type { CollectorAlertReadouts } from "../api-types";
import { useCollectorsStore } from "./collectors";

const generatedAt = "2026-12-07T12:00:00.000Z";
const readouts: CollectorAlertReadouts = {
  queueSummary: { rows: [], totals: { pending: 2, processing: 1, failed: 0 } },
  failureSummary: { days: 7, byType: [], topErrors: [], daily: [] },
  bsrQuality: { days: 7, ok: 1, partial: 0, empty: 0, total: 1 },
  keywordCoverage: { days: 7, jobs: 3, partialJobs: 0, partialRate: 0, topKeywords: [] },
  detailCache: { hits: 2, misses: 1, bySource: { keyword: { hits: 2, misses: 1 }, category: { hits: 0, misses: 0 } } },
  reviewCriticalStats: { days: 30, stats: [] },
  keywordSerpCoverage: { days: 7, rows: [], lowCoverage: [] }
};

describe("useCollectorsStore log pagination", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    vi.spyOn(collectApi, "alerts").mockResolvedValue({ alerts: [], generatedAt });
    vi.spyOn(collectApi, "listJobs").mockResolvedValue([]);
    vi.spyOn(collectApi, "listJobsPage").mockResolvedValue({ jobs: [], total: 0, limit: 50, offset: 0 });
    vi.spyOn(collectApi, "fetchFreshness").mockResolvedValue([]);
    vi.spyOn(collectApi, "fetchQueueStats").mockResolvedValue({
      pendingCount: 0,
      processingCount: 0,
      completedRecentCount: 0,
      failedRecentCount: 0,
      oldestPendingAgeMs: 0
    });
    vi.spyOn(keywordApi, "keywords").mockResolvedValue([]);
    vi.spyOn(categoryApi, "categories").mockResolvedValue([]);
    vi.spyOn(productApi, "listProducts").mockResolvedValue([]);
    vi.spyOn(collectApi, "fetchWorkerStatus").mockResolvedValue({
      alive: false,
      stale: false,
      offline: true,
      ageMs: null,
      workerId: null,
      pid: null,
      host: null,
      startedAt: null,
      lastBeatAt: null,
      version: null,
      lastJobId: null,
      lastStatus: null
    });
  });

  it("uses only the latest page’s labels without fetching full target directories", async () => {
    const job: CollectJob = {
      id: 1, orgId: 1, taskType: "keyword", targetId: 11, date: "2026-12-07", forceRefresh: false,
      status: "pending", createdAt: generatedAt, startedAt: null, completedAt: null,
      errorMessage: null, retryCount: 0, nextAttemptAt: null
    };
    let resolveOlder!: (page: CollectorJobPage) => void;
    const older = new Promise<CollectorJobPage>((resolve) => { resolveOlder = resolve; });
    const latestJob = { ...job, id: 2, targetId: 22 };
    const latestTargets = { keywords: [{ id: 22, keyword: "latest page", marketplace: "amazon.com" }], categories: [], products: [] };
    const listJobsPage = vi.spyOn(collectApi, "listJobsPage")
      .mockReturnValueOnce(older)
      .mockResolvedValueOnce({ jobs: [latestJob], total: 100, limit: 50, offset: 50, targets: latestTargets });
    const store = useCollectorsStore();
    store.jobsTotal = 100;

    const first = store.goToJobsPage(1);
    await store.goToJobsPage(2);
    resolveOlder({
      jobs: [job], total: 100, limit: 50, offset: 0,
      targets: { keywords: [{ id: 11, keyword: "older page", marketplace: "amazon.com" }], categories: [], products: [] }
    });
    await first;

    expect(listJobsPage).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 50, include: "targets" }));
    expect(store.jobs).toEqual([latestJob]);
    expect(store.keywords).toEqual(latestTargets.keywords);
    expect(store.jobsOffset).toBe(50);
    expect(keywordApi.keywords).not.toHaveBeenCalled();
    expect(categoryApi.categories).not.toHaveBeenCalled();
    expect(productApi.listProducts).not.toHaveBeenCalled();
  });

  it("loads the legacy target directories for a page without labels", async () => {
    const store = useCollectorsStore();

    await store.goToJobsPage(1);

    expect(keywordApi.keywords).toHaveBeenCalledOnce();
    expect(categoryApi.categories).toHaveBeenCalledOnce();
    expect(productApi.listProducts).toHaveBeenCalledExactlyOnceWith({ status: "active", limit: 1000 });
  });

  it("shares the alert readouts and keeps a custom failure window separate", async () => {
    const alerts = vi.spyOn(collectApi, "alerts").mockResolvedValue({ alerts: [], generatedAt, readouts });
    const failures = vi.spyOn(collectApi, "failureSummary").mockResolvedValue({ ...readouts.failureSummary, days: 14 });
    const individualLoads = [
      vi.spyOn(collectApi, "queueSummary"), vi.spyOn(collectApi, "bsrQualitySummary"), vi.spyOn(collectApi, "keywordCoverage"),
      vi.spyOn(collectApi, "detailCache"), vi.spyOn(collectApi, "reviewCriticalStats"), vi.spyOn(collectApi, "keywordSerpCoverage")
    ];
    const store = useCollectorsStore();
    await store.fetchCenter();

    expect(alerts).toHaveBeenCalledExactlyOnceWith(true);
    expect(failures).not.toHaveBeenCalled();
    expect(store.queueSummary).toEqual(readouts.queueSummary);
    expect(store.failureSummary).toEqual(readouts.failureSummary);
    expect(store.bsrQuality).toEqual(readouts.bsrQuality);
    expect(store.keywordCoverage).toEqual(readouts.keywordCoverage);
    expect(store.detailCache).toEqual(readouts.detailCache);
    expect(store.reviewCriticalStats).toEqual(readouts.reviewCriticalStats.stats);
    expect(store.keywordSerpCoverage).toEqual(readouts.keywordSerpCoverage);
    expect(store.alerts).toEqual({ alerts: [], generatedAt });

    store.failureDays = 14;
    await store.fetchCenter();
    expect(failures).toHaveBeenCalledExactlyOnceWith(14);
    expect(store.failureSummary).toEqual({ ...readouts.failureSummary, days: 14 });
    for (const load of individualLoads) expect(load).not.toHaveBeenCalled();
  });

  it("loads separate readouts after the bundled request fails", async () => {
    vi.spyOn(collectApi, "alerts").mockRejectedValue(new Error("告警暂不可用"));
    const queue = vi.spyOn(collectApi, "queueSummary").mockResolvedValue(readouts.queueSummary);
    const bsr = vi.spyOn(collectApi, "bsrQualitySummary").mockResolvedValue(readouts.bsrQuality);
    const store = useCollectorsStore();

    await store.fetchCenter();

    expect(queue).toHaveBeenCalledOnce();
    expect(bsr).toHaveBeenCalledExactlyOnceWith(7);
    expect(store.queueSummary).toEqual(readouts.queueSummary);
    expect(store.bsrQuality).toEqual(readouts.bsrQuality);
    expect(store.alerts).toBeNull();
    expect(store.refreshFailed).toBe(true);
  });

  it("keeps log totals from the center response", async () => {
    vi.spyOn(collectApi, "listLogsPage").mockResolvedValue({
      logs: [],
      total: 293,
      limit: 50,
      offset: 0
    });
    const store = useCollectorsStore();

    await store.fetchCenter();

    expect(store.logsTotal).toBe(293);
    expect(store.logsCurrentPage).toBe(1);
    expect(store.logsPageCount).toBe(6);
  });

  it("changes only the log page with a clamped offset", async () => {
    const listLogsPage = vi.spyOn(collectApi, "listLogsPage").mockResolvedValue({
      logs: [],
      total: 293,
      limit: 50,
      offset: 0
    });
    const store = useCollectorsStore();
    await store.fetchCenter();
    listLogsPage.mockResolvedValue({
      logs: [],
      total: 293,
      limit: 50,
      offset: 250
    });

    await store.goToLogsPage(99);

    expect(listLogsPage).toHaveBeenLastCalledWith(50, 250);
    expect(store.logsCurrentPage).toBe(6);
    // Paging the execution log must not re-fetch the queue page.
    expect(collectApi.listJobsPage).toHaveBeenCalledTimes(1);
  });

  it("keeps the previous queue when a refresh fails and shares one in-flight request", async () => {
    const listJobsPage = vi.spyOn(collectApi, "listJobsPage");
    listJobsPage.mockResolvedValueOnce({
      jobs: [{
        id: 7,
        orgId: 1,
        taskType: "review_voc",
        targetId: 3,
        date: "2026-11-19",
        forceRefresh: true,
        status: "failed",
        createdAt: "2026-11-19T01:00:00.000Z",
        startedAt: "2026-11-19T01:00:01.000Z",
        completedAt: "2026-11-19T01:00:04.000Z",
        errorMessage: "Amazon blocked review collection",
        retryCount: 3,
        nextAttemptAt: null
      }],
      total: 1,
      limit: 50,
      offset: 0
    });
    vi.spyOn(collectApi, "listLogsPage").mockResolvedValue({ logs: [], total: 0, limit: 50, offset: 0 });
    const store = useCollectorsStore();
    await store.fetchCenter();

    listJobsPage.mockRejectedValueOnce(new Error("队列暂时不可用"));
    const pending = store.fetchCenter();
    const shared = store.fetchCenter();

    await expect(pending).resolves.toBeUndefined();
    await expect(shared).resolves.toBeUndefined();
    expect(listJobsPage).toHaveBeenCalledTimes(2);
    expect(store.jobs).toHaveLength(1);
    expect(store.refreshFailed).toBe(true);
    expect(store.error).toBe("队列暂时不可用");
    expect(store.refreshing).toBe(false);
  });

  it("does not start a second collection while the first run is still queueing", async () => {
    vi.spyOn(collectApi, "listLogsPage").mockResolvedValue({ logs: [], total: 0, limit: 50, offset: 0 });
    let releaseRun: (jobs: []) => void = () => undefined;
    const run = vi.spyOn(collectApi, "run").mockImplementation(() => new Promise((resolve) => {
      releaseRun = resolve;
    }));
    const store = useCollectorsStore();

    const first = store.runCollection({ taskType: "review_voc", date: "2026-11-19" });
    const second = store.runCollection({ taskType: "review_voc", date: "2026-11-19" });
    expect(store.running).toBe(true);
    releaseRun([]);
    await expect(first).resolves.toEqual([]);
    await expect(second).resolves.toEqual([]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(store.running).toBe(false);
  });

  it("forwards the historical-date confirmation to the collector API", async () => {
    const run = vi.spyOn(collectApi, "run").mockResolvedValue([]);
    const store = useCollectorsStore();
    vi.spyOn(store, "fetchCenter").mockResolvedValue();

    await store.runCollection({
      taskType: "keyword",
      date: "2026-11-19",
      forceRefresh: true,
      confirmHistoricalDate: true
    });

    expect(run).toHaveBeenCalledWith(expect.objectContaining({
      date: "2026-11-19",
      confirmHistoricalDate: true
    }));
  });

  it("delegates queue search and filters to the server instead of filtering the first page", async () => {
    const listJobsPage = vi.spyOn(collectApi, "listJobsPage").mockResolvedValue({
      jobs: [{
        id: 2,
        orgId: 1,
        taskType: "category",
        targetId: 12,
        date: "2026-11-19",
        forceRefresh: false,
        status: "failed",
        createdAt: "2026-11-19T02:00:00.000Z",
        startedAt: "2026-11-19T02:00:01.000Z",
        completedAt: "2026-11-19T02:00:04.000Z",
        errorMessage: "page.waitForSelector timeout",
        retryCount: 1,
        nextAttemptAt: null
      }],
      total: 73,
      limit: 50,
      offset: 0
    });
    const store = useCollectorsStore();
    await store.fetchCenter();

    store.query = "timeout";
    store.statusFilter = "failed";
    store.taskTypeFilter = "category";
    store.sort = "failures";
    await store.goToJobsPage(1);

    expect(listJobsPage).toHaveBeenLastCalledWith(expect.objectContaining({
      query: "timeout",
      status: "failed",
      taskType: "category",
      sort: "failures",
      offset: 0
    }));
    // The visible rows are the server page and the total is the real match count:
    // older failures can no longer hide behind a 200-row client window.
    expect(store.jobs.map((job) => job.id)).toEqual([2]);
    expect(store.jobsTotal).toBe(73);
    expect(store.jobsPageCount).toBe(2);
  });

  it("cancels or retries one job at a time and refreshes the current page", async () => {
    const listJobsPage = vi.spyOn(collectApi, "listJobsPage").mockResolvedValue({ jobs: [], total: 0, limit: 50, offset: 0 });
    const cancel = vi.spyOn(collectApi, "cancelJob").mockResolvedValue({
      job: { id: 4, orgId: 1, taskType: "keyword", targetId: 11, date: "2026-11-19", forceRefresh: false, status: "cancelled", createdAt: "2026-11-19T01:00:00.000Z", startedAt: null, completedAt: null, errorMessage: "用户取消采集任务", retryCount: 0, nextAttemptAt: null },
      message: "待处理任务已取消"
    });
    const retry = vi.spyOn(collectApi, "retryJob").mockResolvedValue({
      job: { id: 5, orgId: 1, taskType: "keyword", targetId: 11, date: "2026-11-19", forceRefresh: false, status: "pending", createdAt: "2026-11-19T01:01:00.000Z", startedAt: null, completedAt: null, errorMessage: null, retryCount: 0, nextAttemptAt: null },
      message: "已创建新的重试任务"
    });
    const store = useCollectorsStore();
    await store.fetchCenter();
    const before = listJobsPage.mock.calls.length;

    await expect(store.cancelJob(4)).resolves.toMatchObject({ status: "cancelled" });
    await expect(store.retryJob(4)).resolves.toMatchObject({ id: 5 });
    expect(cancel).toHaveBeenCalledWith(4);
    expect(retry).toHaveBeenCalledWith(4);
    expect(listJobsPage.mock.calls.length).toBe(before + 2);
    expect(store.jobActionBusyId).toBeNull();
  });

  it("surfaces a failed job action without leaving the row stuck busy", async () => {
    vi.spyOn(collectApi, "listJobsPage").mockResolvedValue({ jobs: [], total: 0, limit: 50, offset: 0 });
    vi.spyOn(collectApi, "cancelJob").mockRejectedValue(new Error("job already completed"));
    const store = useCollectorsStore();
    await store.fetchCenter();

    await expect(store.cancelJob(9)).rejects.toThrow("job already completed");
    expect(store.error).toBe("job already completed");
    expect(store.jobActionBusyId).toBeNull();
  });
});
