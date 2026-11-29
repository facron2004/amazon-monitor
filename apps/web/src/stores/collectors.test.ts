import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { categoryApi } from "../api-categories";
import { collectApi } from "../api-collect";
import { keywordApi } from "../api-keywords";
import { productApi } from "../api-products";
import { useCollectorsStore } from "./collectors";

describe("useCollectorsStore log pagination", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    vi.spyOn(collectApi, "listJobs").mockResolvedValue([]);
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
    expect(collectApi.listJobs).toHaveBeenCalledTimes(1);
  });

  it("keeps the previous queue when a refresh fails and shares one in-flight request", async () => {
    const listJobs = vi.spyOn(collectApi, "listJobs");
    listJobs.mockResolvedValueOnce([{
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
    }]);
    vi.spyOn(collectApi, "listLogsPage").mockResolvedValue({ logs: [], total: 0, limit: 50, offset: 0 });
    const store = useCollectorsStore();
    await store.fetchCenter();

    listJobs.mockRejectedValueOnce(new Error("队列暂时不可用"));
    const pending = store.fetchCenter();
    const shared = store.fetchCenter();

    await expect(pending).resolves.toBeUndefined();
    await expect(shared).resolves.toBeUndefined();
    expect(listJobs).toHaveBeenCalledTimes(2);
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

  it("matches queue search against resolved target names, not numeric target ids", async () => {
    vi.spyOn(collectApi, "listJobs").mockResolvedValue([
      {
        id: 1,
        orgId: 1,
        taskType: "keyword",
        targetId: 11,
        date: "2026-11-19",
        forceRefresh: false,
        status: "completed",
        createdAt: "2026-11-19T01:00:00.000Z",
        startedAt: "2026-11-19T01:00:01.000Z",
        completedAt: "2026-11-19T01:00:04.000Z",
        errorMessage: null,
        retryCount: 0,
        nextAttemptAt: null
      },
      {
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
      }
    ]);
    vi.spyOn(collectApi, "listLogsPage").mockResolvedValue({ logs: [], total: 0, limit: 50, offset: 0 });
    vi.spyOn(keywordApi, "keywords").mockResolvedValue([
      {
        id: 11,
        orgId: 1,
        keyword: "ice maker",
        marketplace: "amazon.com",
        priority: "B",
        zipCode: null,
        language: null,
        categoryTag: null,
        crawlPages: 3,
        status: "enabled",
        createdAt: "2026-11-01T00:00:00.000Z",
        updatedAt: "2026-11-01T00:00:00.000Z",
        lastCollectedAt: null,
        todayStatus: "pending"
      }
    ]);
    const store = useCollectorsStore();
    await store.fetchCenter();

    store.query = "ice maker";
    expect(store.filteredJobs.map((job) => job.id)).toEqual([1]);

    store.query = "timeout";
    expect(store.filteredJobs.map((job) => job.id)).toEqual([2]);

    store.query = "";
    expect(store.filteredJobs).toHaveLength(2);
  });
});
