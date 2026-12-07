import { describe, expect, it, vi } from "vitest";
import type { CollectJob } from "@amazon-monitor/shared";
import { collectApi } from "../api-collect";
import { clearRequestCache, request } from "../api-base";
import {
  CollectJobsWaitTimeoutError,
  collectionDateError,
  confirmHistoricalCollection,
  isCollectJobsWaitTimeoutError,
  isHistoricalCollectionDate,
  waitForCollectJobs
} from "./collect-jobs";

vi.mock("../api-base", () => ({ request: vi.fn(), clearRequestCache: vi.fn() }));

function buildJob(overrides: Partial<CollectJob> = {}): CollectJob {
  return {
    id: 1,
    orgId: 1,
    taskType: "category",
    targetId: 1,
    date: "2026-06-13",
    forceRefresh: false,
    status: "pending",
    createdAt: "2026-06-13T09:27:05.219Z",
    startedAt: null,
    completedAt: null,
    errorMessage: null,
    retryCount: 0,
    nextAttemptAt: null,
    ...overrides
  };
}

describe("waitForCollectJobs", () => {
  it("waits until the queued job completes", async () => {
    const getJobStatus = vi
      .fn<(_: number) => Promise<CollectJob | null>>()
      .mockResolvedValueOnce(buildJob({ status: "processing", startedAt: "2026-06-13T09:27:06.613Z" }))
      .mockResolvedValueOnce(
        buildJob({
          status: "completed",
          startedAt: "2026-06-13T09:27:06.613Z",
          completedAt: "2026-06-13T09:29:06.613Z"
        })
      );

    const sleep = vi.fn(async () => undefined);

    const [job] = await waitForCollectJobs([buildJob()], {
      getJobStatus,
      sleep,
      timeoutMs: 10_000
    });

    expect(job.status).toBe("completed");
    expect(getJobStatus).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("surfaces the backend failure message", async () => {
    const getJobStatus = vi
      .fn<(_: number) => Promise<CollectJob | null>>()
      .mockResolvedValueOnce(
        buildJob({
          status: "failed",
          errorMessage: "page.goto: net::ERR_NETWORK_ACCESS_DENIED"
        })
      );

    await expect(
      waitForCollectJobs([buildJob()], {
        getJobStatus,
        timeoutMs: 10_000
      })
    ).rejects.toThrow("page.goto: net::ERR_NETWORK_ACCESS_DENIED");
  });

  it("notifies after each queue status poll", async () => {
    const processingJob = buildJob({ status: "processing", startedAt: "2026-06-13T09:27:06.613Z" });
    const getJobStatus = vi
      .fn<(_: number) => Promise<CollectJob | null>>()
      .mockResolvedValueOnce(processingJob)
      .mockResolvedValueOnce(
        buildJob({
          status: "completed",
          startedAt: "2026-06-13T09:27:06.613Z",
          completedAt: "2026-06-13T09:29:06.613Z"
        })
      );
    const onPoll = vi.fn<(_: readonly CollectJob[]) => Promise<void>>(async () => undefined);

    await waitForCollectJobs([buildJob()], {
      getJobStatus,
      onPoll,
      sleep: async () => undefined,
      timeoutMs: 10_000
    });

    expect(onPoll).toHaveBeenCalledTimes(2);
    expect(onPoll.mock.calls[0][0]).toEqual([processingJob]);
    expect(onPoll.mock.calls[1][0]).toEqual([]);
  });

  it("distinguishes a wait timeout from a failed job", async () => {
    let now = 0;
    const processingJob = buildJob({ status: "processing" });
    const result = await waitForCollectJobs([processingJob], {
      getJobStatus: async () => processingJob,
      now: () => now,
      sleep: async (ms) => { now += ms; },
      pollIntervalMs: 1_000,
      timeoutMs: 1_000
    }).catch((error: unknown) => error);

    expect(isCollectJobsWaitTimeoutError(result)).toBe(true);
    expect(result).toBeInstanceOf(CollectJobsWaitTimeoutError);
    if (isCollectJobsWaitTimeoutError(result)) {
      expect(result.pendingJobs).toEqual([processingJob]);
      expect(result.message).toContain("后台");
    }
  });
});

describe("collection date guard", () => {
  it("rejects future dates and missing dates before enqueueing", () => {
    expect(collectionDateError("2026-12-08", "2026-12-07")).toContain("未来日期");
    expect(collectionDateError("", "2026-12-07")).toContain("选择数据日期");
    expect(collectionDateError("2026-12-07", "2026-12-07")).toBeNull();
    expect(collectionDateError("2026-12-06", "2026-12-07")).toBeNull();
  });

  it("requires explicit confirmation for a historical live collection", async () => {
    const confirm = vi.fn(async () => true);
    await expect(confirmHistoricalCollection("2026-12-06", "2026-12-07", confirm)).resolves.toBe(true);
    expect(confirm).toHaveBeenCalledWith(
      expect.stringContaining("不会还原当天真实的历史榜单"),
      expect.objectContaining({ confirmLabel: "确认重采" })
    );
  });

  it("does not prompt for today and respects cancellation", async () => {
    const confirm = vi.fn(async () => false);
    await expect(confirmHistoricalCollection("2026-12-07", "2026-12-07", confirm)).resolves.toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(isHistoricalCollectionDate("2026-12-06", "2026-12-07")).toBe(true);
    await expect(confirmHistoricalCollection("2026-12-06", "2026-12-07", confirm)).resolves.toBe(false);
  });
});

describe("collection polling requests", () => {
  it("bypasses the shared GET cache on every single-job poll", async () => {
    const requestMock = vi.mocked(request);
    requestMock.mockReset();
    requestMock.mockImplementation(async () => buildJob() as never);
    vi.mocked(clearRequestCache).mockClear();

    await collectApi.collectJob(7);
    await collectApi.collectJob(7);

    const firstPath = requestMock.mock.calls[0]?.[0];
    const secondPath = requestMock.mock.calls[1]?.[0];
    expect(firstPath).toMatch(/^\/collectors\/jobs\/7\?poll=/);
    expect(secondPath).toMatch(/^\/collectors\/jobs\/7\?poll=/);
    expect(secondPath).not.toBe(firstPath);
    expect(requestMock.mock.calls[0]?.[1]?.cache).toBe("no-store");
    expect(clearRequestCache).toHaveBeenCalledWith(firstPath);
    expect(clearRequestCache).toHaveBeenCalledWith(secondPath);
  });

  it("keeps topbar queue and Worker polls uncached as well", async () => {
    const requestMock = vi.mocked(request);
    requestMock.mockReset();
    requestMock.mockImplementation(async () => ({}) as never);

    await collectApi.fetchQueueStats();
    await collectApi.fetchWorkerStatus();

    expect(requestMock.mock.calls[0]?.[0]).toMatch(/^\/collectors\/queue-stats\?poll=/);
    expect(requestMock.mock.calls[1]?.[0]).toMatch(/^\/collectors\/worker-status\?poll=/);
    expect(requestMock.mock.calls.every((call) => call[1]?.cache === "no-store")).toBe(true);
  });
});
