import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { ref } from "vue";
import { isoDate, type CollectJob } from "@amazon-monitor/shared";
import { keywordApi } from "../api-keywords";
import { confirmAction } from "../utils/confirm-action";
import { useKeywords } from "./useKeywords";
import { CollectJobsWaitTimeoutError, waitForCollectJobs } from "./collect-jobs";

vi.mock("../utils/confirm-action", () => ({ confirmAction: vi.fn() }));
vi.mock("./collect-jobs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./collect-jobs")>();
  return { ...actual, waitForCollectJobs: vi.fn() };
});

function buildJob(id = 1): CollectJob {
  return {
    id,
    orgId: 1,
    taskType: "keyword",
    targetId: 11,
    date: "2026-12-07",
    forceRefresh: true,
    status: "pending",
    createdAt: "2026-12-07T01:00:00.000Z",
    startedAt: null,
    completedAt: null,
    errorMessage: null,
    retryCount: 0,
    nextAttemptAt: null
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function setup(date = isoDate()) {
  setActivePinia(createPinia());
  const collecting = ref(false);
  const setAction = vi.fn();
  const setError = vi.fn();
  const loadCurrentView = vi.fn(async () => undefined);
  const refreshCollectionStatus = vi.fn(async () => undefined);
  const collectAllCategories = vi.fn<(date: string, confirmHistoricalDate: boolean) => Promise<CollectJob[]>>(async () => []);
  const workflow = useKeywords({
    date: ref(date),
    collecting,
    setAction,
    setError,
    renderKeywordChart: vi.fn(async () => undefined),
    loadCurrentView,
    collectAllCategories,
    refreshCollectionStatus
  });
  return {
    workflow,
    collecting,
    setAction,
    setError,
    loadCurrentView,
    refreshCollectionStatus,
    collectAllCategories
  };
}

describe("keyword collection workflow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(confirmAction).mockReset().mockResolvedValue(true);
    vi.mocked(waitForCollectJobs).mockReset().mockResolvedValue([]);
  });

  it("enqueues a full run as background work without reloading it as completed", async () => {
    const today = isoDate();
    const collect = vi.spyOn(keywordApi, "collect").mockResolvedValue([buildJob(1)]);
    const app = setup(today);
    app.collectAllCategories.mockResolvedValue([buildJob(2), buildJob(3)]);

    await app.workflow.runCollection();

    expect(collect).toHaveBeenCalledWith({
      date: today,
      forceRefresh: true,
      confirmHistoricalDate: false
    });
    expect(app.collectAllCategories).toHaveBeenCalledWith(today, false);
    expect(app.refreshCollectionStatus).toHaveBeenCalledTimes(1);
    expect(app.setAction).toHaveBeenCalledWith(expect.stringContaining("3 个任务"));
    expect(app.setAction).toHaveBeenCalledWith(expect.stringContaining("后台执行"));
    expect(waitForCollectJobs).not.toHaveBeenCalled();
    expect(app.loadCurrentView).not.toHaveBeenCalled();
    expect(app.collecting.value).toBe(false);
  });

  it("passes the historical confirmation contract after the user accepts", async () => {
    const job = buildJob();
    const collect = vi.spyOn(keywordApi, "collect").mockResolvedValue(job);
    const app = setup("2026-12-01");

    await app.workflow.runCollection(job.targetId);

    expect(confirmAction).toHaveBeenCalledTimes(1);
    expect(collect).toHaveBeenCalledWith(expect.objectContaining({
      keywordId: job.targetId,
      date: "2026-12-01",
      confirmHistoricalDate: true
    }));
    expect(app.loadCurrentView).toHaveBeenCalledWith(true);
  });

  it("shares one historical confirmation with both full-run domains", async () => {
    const collect = vi.spyOn(keywordApi, "collect").mockResolvedValue([]);
    const app = setup("2026-12-01");

    await app.workflow.runCollection();

    expect(collect).toHaveBeenCalledWith(expect.objectContaining({
      date: "2026-12-01",
      confirmHistoricalDate: true
    }));
    expect(app.collectAllCategories).toHaveBeenCalledWith("2026-12-01", true);
  });

  it("does not enqueue a historical run when confirmation is cancelled", async () => {
    vi.mocked(confirmAction).mockResolvedValue(false);
    const collect = vi.spyOn(keywordApi, "collect").mockResolvedValue(buildJob());
    const app = setup("2026-12-01");

    await app.workflow.runCollection(11);

    expect(collect).not.toHaveBeenCalled();
    expect(app.collecting.value).toBe(false);
    expect(app.setError).not.toHaveBeenCalled();
  });

  it("blocks future dates before confirmation or API calls", async () => {
    const collect = vi.spyOn(keywordApi, "collect").mockResolvedValue(buildJob());
    const app = setup("2999-01-01");

    await app.workflow.runCollection();

    expect(collect).not.toHaveBeenCalled();
    expect(confirmAction).not.toHaveBeenCalled();
    expect(app.setError).toHaveBeenCalledWith(expect.stringContaining("未来日期"));
  });

  it("reports a wait timeout as background work, not a collection failure", async () => {
    const job = buildJob();
    vi.spyOn(keywordApi, "collect").mockResolvedValue(job);
    vi.mocked(waitForCollectJobs).mockRejectedValueOnce(new CollectJobsWaitTimeoutError([job]));
    const app = setup();

    await app.workflow.runCollection(job.targetId);

    expect(app.setAction).toHaveBeenCalledWith(expect.stringContaining("后台执行"));
    expect(app.setError).not.toHaveBeenCalled();
    expect(app.loadCurrentView).not.toHaveBeenCalled();
  });

  it("allows only one collection action while the first request is in flight", async () => {
    const pending = deferred<CollectJob>();
    const collect = vi.spyOn(keywordApi, "collect").mockImplementation(() => pending.promise);
    const app = setup();

    const first = app.workflow.runCollection(11);
    const second = app.workflow.runCollection(11);
    await Promise.resolve();
    await Promise.resolve();

    expect(collect).toHaveBeenCalledTimes(1);
    pending.resolve(buildJob());
    await Promise.all([first, second]);
    expect(app.collecting.value).toBe(false);
  });
});
