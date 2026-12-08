import type { CollectTaskLog } from "@amazon-monitor/shared";
import { describe, expect, it, vi } from "vitest";
import { openAppStore, type ClaimedCollectJob } from "./store.js";
import { retryDelayMs, retryDelayMsWithJitter, restartWorkerInProcess, runJobWithTimeout, startWorker, stopWorker } from "./worker.js";

describe("worker job timeout", () => {
  it("prefers Retry-After and otherwise uses bounded exponential backoff", () => {
    expect(retryDelayMs(0)).toBe(1_000);
    expect(retryDelayMs(2)).toBe(4_000);
    expect(retryDelayMs(99)).toBe(5 * 60_000);
    expect(retryDelayMs(0, 12_345)).toBe(12_345);
    expect(retryDelayMs(0, Number.POSITIVE_INFINITY)).toBe(1_000);
  });

  it("adds exponential full jitter or ±20% jitter around Retry-After", () => {
    expect(retryDelayMsWithJitter(0, undefined, () => 0)).toBe(1_000);
    expect(retryDelayMsWithJitter(0, undefined, () => 0.5)).toBe(1_500);
    expect(retryDelayMsWithJitter(99, undefined, () => 0.9)).toBe(5 * 60_000);
    expect(retryDelayMsWithJitter(0, 10_000, () => 0)).toBe(8_000);
    expect(retryDelayMsWithJitter(0, 10_000, () => 0.5)).toBe(10_000);
    expect(retryDelayMsWithJitter(0, 12_345, () => 0.9)).toBe(Math.round(12_345 * 1.16));
  });

  it("aborts the running job and rejects at the deadline", async () => {
    let signal: AbortSignal | undefined;
    const store = openAppStore(":memory:");
    store.reset();
    const queued = store.pushJob("keyword", 1, "2026-05-17");
    const job = store.claimNextJob("timeout-test-worker", 60_000)!;

    // Measure the deadline itself, not the in-memory schema build above: on a loaded
    // CI box openAppStore() alone can exceed a second, which made this assertion
    // report a timeout regression whenever the machine was busy.
    const startedAt = Date.now();
    await expect(
      runJobWithTimeout(
        store,
        job,
        20,
        async (_store, _job, options) => {
          signal = options?.signal;
          return new Promise<CollectTaskLog>(() => undefined);
        }
      )
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(signal?.aborted).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(store.getJobStatus(queued.id)?.status).toBe("processing");
  });

  it("restarts an embedded worker on a new worker id without terminating the API process", async () => {
    const store = openAppStore(":memory:");
    try {
      const restarted = await restartWorkerInProcess(store);

      expect(restarted.interruptedJobIds).toEqual([]);
      expect(store.getWorkerStatus()).toMatchObject({
        workerId: restarted.workerId,
        pid: process.pid,
        offline: false
      });
    } finally {
      await stopWorker();
    }
  });

  it("stops claiming work, aborts the active runner, and drains on shutdown", async () => {
    const store = openAppStore(":memory:");
    store.reset();
    const first = store.pushJob("keyword", 1, "2026-05-17");
    const second = store.pushJob("keyword", 2, "2026-05-17");
    let runnerSignal: AbortSignal | undefined;
    let signalStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });

    const worker = startWorker(store, {
      workerId: "shutdown-test-worker",
      concurrency: 1,
      pollIntervalMs: 1,
      heartbeatIntervalMs: 5,
      reaperIntervalMs: 5,
      leaseDurationMs: 60_000,
      drainTimeoutMs: 500,
      handleSignals: false,
      runner: async (_store, _job, options) => {
        runnerSignal = options?.signal;
        signalStarted?.();
        return new Promise<CollectTaskLog>(() => undefined);
      }
    });

    await started;
    await stopWorker();
    await worker;

    expect(runnerSignal?.aborted).toBe(true);
    expect(store.getJobStatus(first.id)?.status).toBe("pending");
    expect(store.getJobStatus(second.id)?.status).toBe("pending");
  });

  it("renews active lanes together and cancels only the runner that lost its lease", async () => {
    const store = openAppStore(":memory:");
    const first = store.pushJob("keyword", 1, "2026-05-17");
    const second = store.pushJob("keyword", 2, "2026-05-17");
    const renew = vi.spyOn(store, "renewJobLeases");
    const runners = new Map<number, { job: ClaimedCollectJob; signal?: AbortSignal }>();
    const worker = startWorker(store, {
      workerId: "batch-renewal-test-worker",
      concurrency: 2,
      pollIntervalMs: 1,
      heartbeatIntervalMs: 5,
      leaseDurationMs: 60_000,
      handleSignals: false,
      runner: async (_store, job, options) => {
        runners.set(job.id, { job, signal: options?.signal });
        return new Promise<CollectTaskLog>(() => undefined);
      }
    });
    try {
      await vi.waitFor(() => expect(renew).toHaveBeenCalledWith(
        "batch-renewal-test-worker",
        expect.arrayContaining([expect.objectContaining({ id: first.id }), expect.objectContaining({ id: second.id })]),
        60_000
      ));
      const { job, signal } = runners.get(first.id)!;
      expect(store.completeJob(job.id, job.leaseOwner, job.leaseToken)).toBe(true);
      await vi.waitFor(() => expect(signal?.aborted).toBe(true));
      expect(runners.get(second.id)?.signal?.aborted).toBe(false);
      expect(store.getJobStatus(second.id)?.status).toBe("processing");
    } finally {
      await stopWorker();
      await worker;
    }
  });

  it("keeps claiming jobs when a heartbeat lease renewal throws", async () => {
    const store = openAppStore(":memory:");
    store.reset();
    const queued = store.pushJob("keyword", 1, "2026-05-17");
    // The service store is a networked PostgreSQL database behind a synchronous
    // shim, so a heartbeat renewal can fail transiently. It runs on setInterval:
    // an escaping throw is an uncaught exception, and the copy issued before the
    // lane loop starts would leave `activeWorker` set with no lane claiming work
    // — the queue then sits still until someone restarts the process.
    const renew = vi.spyOn(store, "renewJobLeases").mockImplementation(() => {
      throw new Error("connection terminated unexpectedly");
    });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let runnerCalls = 0;
    const worker = startWorker(store, {
      workerId: "heartbeat-failure-test-worker",
      concurrency: 1,
      pollIntervalMs: 1,
      heartbeatIntervalMs: 5,
      reaperIntervalMs: 5,
      leaseDurationMs: 60_000,
      handleSignals: false,
      runner: async (_store, job) => {
        runnerCalls += 1;
        return {
          id: 1,
          orgId: job.orgId,
          taskType: job.taskType,
          keywordId: job.targetId,
          keyword: null,
          marketplace: null,
          status: "success" as const,
          startTime: "2026-05-17T00:00:00.000Z",
          endTime: "2026-05-17T00:00:01.000Z",
          pageCount: 1,
          successCount: 1,
          failCount: 0,
          errorMessage: null,
          retryCount: 0,
          createdAt: "2026-05-17T00:00:00.000Z"
        };
      }
    });

    try {
      await vi.waitFor(() => expect(runnerCalls).toBe(1));
      await vi.waitFor(() => expect(store.getJobStatus(queued.id)?.status).toBe("completed"));
      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining("renewJobLeases failed"),
        expect.any(Error)
      );
    } finally {
      renew.mockRestore();
      errorLog.mockRestore();
      await stopWorker();
      // A regression rejects startWorker instead of running the lanes; keep that
      // failure on the assertions above rather than on an unhandled rejection.
      await worker.catch(() => undefined);
    }
  });

  it("dispatches Agent recovery after completion and drains ready jobs without waiting for an idle poll", async () => {
    const store = openAppStore(":memory:");
    store.reset();
    const first = store.pushJob("keyword", 1, "2026-05-17");
    const second = store.pushJob("keyword", 2, "2026-05-17");
    const recoveryDispatches: Array<{ id: number; status: string | undefined }> = [];
    const worker = startWorker(store, {
      workerId: "recovery-dispatch-test-worker",
      concurrency: 1,
      pollIntervalMs: 30_000,
      heartbeatIntervalMs: 5,
      reaperIntervalMs: 5,
      leaseDurationMs: 60_000,
      handleSignals: false,
      runner: async (_store, job) => ({
        id: 1,
        orgId: job.orgId,
        taskType: job.taskType,
        keywordId: job.targetId,
        keyword: null,
        marketplace: null,
        status: "success",
        startTime: "2026-05-17T00:00:00.000Z",
        endTime: "2026-05-17T00:00:01.000Z",
        pageCount: 1,
        successCount: 1,
        failCount: 0,
        errorMessage: null,
        retryCount: 0,
        createdAt: "2026-05-17T00:00:00.000Z",
      }),
      onJobCompleted: (job) => {
        recoveryDispatches.push({ id: job.id, status: store.getJobStatus(job.id)?.status });
      },
    });

    try {
      await vi.waitFor(() => expect(recoveryDispatches).toEqual([
        { id: first.id, status: "completed" },
        { id: second.id, status: "completed" }
      ]));
    } finally {
      await stopWorker();
      await worker;
    }
  });

  it("does not requeue a runner-declared terminal failure", async () => {
    const store = openAppStore(":memory:");
    store.reset();
    const queued = store.pushJob("data_source_sync", 1, "2026-05-17");
    let runnerStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      runnerStarted = resolve;
    });

    const worker = startWorker(store, {
      workerId: "terminal-failure-test-worker",
      concurrency: 1,
      pollIntervalMs: 1,
      heartbeatIntervalMs: 5,
      reaperIntervalMs: 5,
      leaseDurationMs: 60_000,
      maxRetries: 3,
      handleSignals: false,
      runner: async (_store, job) => {
        runnerStarted?.();
        return {
          id: 1,
          orgId: job.orgId,
          taskType: job.taskType,
          keywordId: null,
          keyword: "terminal SP-API failure",
          marketplace: null,
          status: "failed" as const,
          startTime: "2026-05-17T00:00:00.000Z",
          endTime: "2026-05-17T00:00:01.000Z",
          pageCount: 0,
          successCount: 0,
          failCount: 1,
          errorMessage: "SP-API credentials are invalid",
          retryCount: 0,
          createdAt: "2026-05-17T00:00:00.000Z",
          retryable: false
        };
      }
    });

    await started;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (store.getJobStatus(queued.id)?.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(store.getJobStatus(queued.id)).toMatchObject({ status: "failed", retryCount: 1 });

    await stopWorker();
    await worker;
  });

  it("persists a transient runner Retry-After on the pending queue job", async () => {
    const store = openAppStore(":memory:");
    store.reset();
    const queued = store.pushJob("data_source_sync", 2, "2026-05-17");
    let runnerCalls = 0;
    let workerPromise: Promise<void> | undefined;
    const started = new Promise<void>((resolve) => {
      const worker = startWorker(store, {
        workerId: "retry-after-test-worker",
        concurrency: 1,
        pollIntervalMs: 1,
        heartbeatIntervalMs: 5,
        reaperIntervalMs: 5,
        leaseDurationMs: 60_000,
        maxRetries: 3,
        handleSignals: false,
        runner: async (_store, job) => {
          runnerCalls += 1;
          resolve();
          return {
            id: 1,
            orgId: job.orgId,
            taskType: job.taskType,
            keywordId: null,
            keyword: "transient SP-API failure",
            marketplace: null,
            status: "failed" as const,
            startTime: "2026-05-17T00:00:00.000Z",
            endTime: "2026-05-17T00:00:01.000Z",
            pageCount: 0,
            successCount: 0,
            failCount: 1,
            errorMessage: "SP-API is rate limited",
            retryCount: job.retryCount,
            createdAt: "2026-05-17T00:00:00.000Z",
            retryable: true,
            retryAfterMs: 30_000
          };
        }
      });
      workerPromise = worker;
      void worker.catch(() => undefined);
    });

    await started;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (store.getJobStatus(queued.id)?.status === "pending") break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(store.getJobStatus(queued.id)).toMatchObject({
      status: "pending",
      retryCount: 1,
      nextAttemptAt: expect.any(String)
    });
    expect(runnerCalls).toBe(1);
    await stopWorker();
    await workerPromise!;
  });

  it("persists runtime telemetry on heartbeats and preserves maxRetries when deferred by cooldown", async () => {
    const store = openAppStore(":memory:");
    store.reset();
    const queued = store.pushJob("keyword", 7, "2026-05-17");
    let attempts = 0;
    let resolveDeferred: (() => void) | undefined;
    const deferredTwice = new Promise<void>((resolve) => {
      resolveDeferred = resolve;
    });
    const worker = startWorker(store, {
      workerId: "telemetry-cooldown-worker",
      concurrency: 1,
      pollIntervalMs: 1,
      heartbeatIntervalMs: 20,
      reaperIntervalMs: 50,
      leaseDurationMs: 60_000,
      maxRetries: 1,
      handleSignals: false,
      runner: async (_store, job) => {
        attempts += 1;
        if (attempts >= 2) {
          resolveDeferred?.();
        }
        return {
          id: 1,
          orgId: job.orgId,
          taskType: "keyword_collect",
          keywordId: job.targetId,
          keyword: "deferred",
          marketplace: "amazon.com",
          status: "failed" as const,
          startTime: "2026-05-17T00:00:00.000Z",
          endTime: "2026-05-17T00:00:01.000Z",
          pageCount: 0,
          successCount: 0,
          failCount: 1,
          errorMessage: "breaker open",
          retryCount: job.retryCount,
          createdAt: "2026-05-17T00:00:00.000Z",
          retryable: true,
          retryAfterMs: 5,
          deferredByCooldown: true
        };
      }
    });

    try {
      await deferredTwice;
      await vi.waitFor(() => {
        const job = store.getJobStatus(queued.id);
        expect(job?.status).toBe("pending");
        expect(job?.retryCount).toBeGreaterThanOrEqual(2);
      });
      const status = store.getWorkerStatus() as ReturnType<typeof store.getWorkerStatus> & {
        runtimeMetrics?: { browserPool: unknown; proxyPool: unknown; pacers: unknown; breakers: unknown[]; detailCache: unknown } | null;
      };
      expect(status.runtimeMetrics).toMatchObject({
        capturedAt: expect.any(String),
        browserPool: expect.objectContaining({ launches: expect.any(Number) }),
        proxyPool: expect.objectContaining({ configuredStaticProxies: expect.any(Number) }),
        pacers: expect.objectContaining({ search: expect.any(Object), review: expect.any(Object) }),
        breakers: expect.any(Array),
        detailCache: expect.objectContaining({ hits: expect.any(Number), misses: expect.any(Number) })
      });
    } finally {
      await stopWorker();
      await worker;
    }
  });
});
