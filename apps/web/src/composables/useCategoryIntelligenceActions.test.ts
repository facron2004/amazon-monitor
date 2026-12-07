import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { isoDate, type CollectJob } from "@amazon-monitor/shared";
import { categoryApi } from "../api-categories";
import { reportsApi } from "../api-reports";
import type { CategoryReportResponse } from "../api-types";
import { confirmAction } from "../utils/confirm-action";
import { useCategoryIntelligenceActions } from "./useCategoryIntelligenceActions";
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
    taskType: "category",
    targetId: 42,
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
  const collecting = ref(false);
  const setAction = vi.fn();
  const setError = vi.fn();
  const loadCategories = vi.fn(async () => undefined);
  const refreshCollectionStatus = vi.fn(async () => undefined);
  const actions = useCategoryIntelligenceActions({
    store: {
      selectedCategoryId: 42,
      categoryDataDate: date,
      loadCategories,
      loadCategoryDetail: vi.fn(async () => undefined),
      createCategory: vi.fn(async () => undefined),
      toggleCategory: vi.fn(async () => undefined)
    },
    date: ref(date),
    collecting,
    categoryReport: ref<CategoryReportResponse | null>(null),
    setAction,
    setError,
    refreshCollectionStatus
  });
  return { actions, collecting, setAction, setError, loadCategories, refreshCollectionStatus };
}

describe("category collection workflow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(confirmAction).mockReset().mockResolvedValue(true);
    vi.mocked(waitForCollectJobs).mockReset().mockResolvedValue([]);
    vi.spyOn(reportsApi, "category").mockResolvedValue({} as never);
  });

  it("uses the all-category endpoint without falling back to the selected category", async () => {
    const collectAll = vi.spyOn(categoryApi, "collectAllCategories").mockResolvedValue([buildJob(1), buildJob(2)]);
    const collectOne = vi.spyOn(categoryApi, "collectCategory").mockResolvedValue(buildJob());
    const app = setup();

    await app.actions.runCategoryCollection();

    expect(collectAll).toHaveBeenCalledWith({
      date: isoDate(),
      forceRefresh: true,
      confirmHistoricalDate: false
    });
    expect(collectOne).not.toHaveBeenCalled();
    expect(waitForCollectJobs).not.toHaveBeenCalled();
    expect(app.loadCategories).not.toHaveBeenCalled();
    expect(app.setAction).toHaveBeenCalledWith(expect.stringContaining("2 个类目"));
    expect(app.setAction).toHaveBeenCalledWith(expect.stringContaining("后台执行"));
  });

  it("uses the concrete id for single-category collection", async () => {
    const collectAll = vi.spyOn(categoryApi, "collectAllCategories").mockResolvedValue([]);
    const collectOne = vi.spyOn(categoryApi, "collectCategory").mockResolvedValue(buildJob());
    const app = setup();

    await app.actions.runCategoryCollection(7);

    expect(collectOne).toHaveBeenCalledWith(7, expect.objectContaining({ confirmHistoricalDate: false }));
    expect(collectAll).not.toHaveBeenCalled();
    expect(waitForCollectJobs).toHaveBeenCalledTimes(1);
    expect(app.loadCategories).toHaveBeenCalledWith(isoDate());
  });

  it("sends the historical confirmation flag only after acceptance", async () => {
    const collectAll = vi.spyOn(categoryApi, "collectAllCategories").mockResolvedValue([buildJob()]);
    const app = setup("2026-12-01");

    await app.actions.runCategoryCollection();

    expect(collectAll).toHaveBeenCalledWith(expect.objectContaining({
      date: "2026-12-01",
      confirmHistoricalDate: true
    }));
  });

  it("does not call either endpoint after cancellation or for a future date", async () => {
    const collectAll = vi.spyOn(categoryApi, "collectAllCategories").mockResolvedValue([]);
    const collectOne = vi.spyOn(categoryApi, "collectCategory").mockResolvedValue(buildJob());
    vi.mocked(confirmAction).mockResolvedValue(false);

    const cancelled = setup("2026-12-01");
    await cancelled.actions.runCategoryCollection();
    expect(collectAll).not.toHaveBeenCalled();

    const future = setup("2999-01-01");
    await future.actions.runCategoryCollection();
    expect(collectAll).not.toHaveBeenCalled();
    expect(collectOne).not.toHaveBeenCalled();
    expect(future.setError).toHaveBeenCalledWith(expect.stringContaining("未来日期"));
  });

  it("treats a single-category wait timeout as background work", async () => {
    const job = buildJob();
    vi.spyOn(categoryApi, "collectCategory").mockResolvedValue(job);
    vi.mocked(waitForCollectJobs).mockRejectedValueOnce(new CollectJobsWaitTimeoutError([job]));
    const app = setup();

    await app.actions.runCategoryCollection(42);

    expect(app.setAction).toHaveBeenCalledWith(expect.stringContaining("后台执行"));
    expect(app.setError).not.toHaveBeenCalled();
    expect(app.loadCategories).not.toHaveBeenCalled();
  });

  it("prevents duplicate submissions while a category request is in flight", async () => {
    const pending = deferred<CollectJob>();
    const collectOne = vi.spyOn(categoryApi, "collectCategory").mockImplementation(() => pending.promise);
    const app = setup();

    const first = app.actions.runCategoryCollection(42);
    const second = app.actions.runCategoryCollection(42);
    await Promise.resolve();
    await Promise.resolve();

    expect(collectOne).toHaveBeenCalledTimes(1);
    pending.resolve(buildJob());
    await Promise.all([first, second]);
    expect(app.collecting.value).toBe(false);
  });
});
