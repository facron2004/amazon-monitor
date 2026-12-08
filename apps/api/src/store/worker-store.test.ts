import { describe, expect, it, beforeEach } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { hostname } from "node:os";
import { openAppStore, createStore, initSchema } from "../store.js";
import { extractWorkerRuntimeMetrics, type WorkerHeartbeatWithRuntimeInput } from "./worker-store.js";

describe("WorkerStore", () => {
  let store: ReturnType<typeof openAppStore>;

  beforeEach(() => {
    // In-memory sqlite for isolation. `reset()` clears the heartbeat table
    // alongside the queue so each test starts blank.
    store = openAppStore(":memory:");
    store.reset();
  });

  it("reports offline when no Worker has ever heart-beated", () => {
    const status = store.getWorkerStatus();
    expect(status).toMatchObject({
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

  it("marks a fresh heart-beat as alive", () => {
    const startedAt = "2026-06-26T10:00:00.000Z";
    store.recordWorkerHeartbeat({
      workerId: "w-1",
      pid: process.pid,
      host: "test-host",
      startedAt,
      version: "0.2.0",
      lastJobId: 30,
      lastStatus: "completed"
    });

    const status = store.getWorkerStatus();
    expect(status.alive).toBe(true);
    expect(status.stale).toBe(false);
    expect(status.offline).toBe(false);
    expect(status.ageMs).not.toBeNull();
    expect(status.ageMs).toBeLessThanOrEqual(15_000);
    expect(status.workerId).toBe("w-1");
    expect(status.pid).toBe(process.pid);
    expect(status.host).toBe("test-host");
    expect(status.startedAt).toBe(startedAt);
    expect(status.version).toBe("0.2.0");
    expect(status.lastJobId).toBe(30);
    expect(status.lastStatus).toBe("completed");
  });

  it("updates lastBeatAt and last job info without changing startedAt", () => {
    const startedAt = "2026-06-26T10:00:00.000Z";
    store.recordWorkerHeartbeat({
      workerId: "w-1",
      pid: 4242,
      host: "test-host",
      startedAt,
      version: "0.2.0",
      lastJobId: 30,
      lastStatus: "completed"
    });
    store.recordWorkerHeartbeat({
      workerId: "w-1",
      pid: 4242,
      host: "test-host",
      startedAt,
      version: "0.2.0",
      lastJobId: 31,
      lastStatus: "failed"
    });

    const status = store.getWorkerStatus();
    expect(status.startedAt).toBe(startedAt);
    expect(status.lastJobId).toBe(31);
    expect(status.lastStatus).toBe("failed");
    expect(status.workerId).toBe("w-1");
  });

  it("reset() clears the heartbeat row", () => {
    store.recordWorkerHeartbeat({
      workerId: "w-1",
      pid: 4242,
      host: "test-host",
      startedAt: "2026-06-26T10:00:00.000Z",
      version: "0.2.0"
    });
    expect(store.getWorkerStatus().workerId).toBe("w-1");

    store.reset();
    expect(store.getWorkerStatus().workerId).toBeNull();
  });

  it("keeps an active remote Worker visible instead of probing its PID on the API host", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const scoped = createStore(db);
    try {
      scoped.recordWorkerHeartbeat({
        workerId: "remote-worker",
        pid: 999999,
        host: "different-container",
        startedAt: new Date().toISOString(),
        version: "test"
      });
      expect(scoped.getWorkerStatus()).toMatchObject({ workerId: "remote-worker", alive: true, offline: false });
    } finally {
      db.close();
    }
  });

  it("selects a live heartbeat even when an offline Worker also has a heartbeat row", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const scoped = createStore(db);
    try {
      const now = Date.now();
      db.prepare(`INSERT INTO amazon_worker_heartbeat
        (worker_id, pid, host, started_at, last_beat_at, version, last_job_id, last_status)
        VALUES (?, ?, ?, ?, ?, 'test', NULL, NULL)`).run(
          "offline-worker", 999999, hostname(), new Date(now - 300000).toISOString(), new Date(now).toISOString()
        );
      scoped.recordWorkerHeartbeat({
        workerId: "live-worker",
        pid: process.pid,
        host: hostname(),
        startedAt: new Date().toISOString(),
        version: "test"
      });
      expect(scoped.getWorkerStatus()).toMatchObject({ workerId: "live-worker", alive: true });
    } finally {
      db.close();
    }
  });

  it("persists and parses runtime telemetry snapshots on worker heartbeat rows", () => {
    const payload = {
      capturedAt: "2026-12-07T08:00:00.000Z",
      browserPool: { launches: 2, reuses: 5, concurrentPeak: 2, activeLeases: 1, idleCloses: 0 },
      proxyPool: {
        configuredStaticProxies: 1,
        activeStaticProxies: 1,
        coolingDownStaticProxies: 0,
        maxFailures: 3,
        dynamicApiConfigured: false,
        dynamicApiFailureCount: 0,
        directConnectionRequests: 0,
        exhaustedEvents: 0,
        lastExhaustedAt: null,
        failClosed: false
      },
      pacers: {
        search: { minIntervalMs: 3000, jitterMs: 1500, blockPenaltyMs: 30000, consecutiveBlocks: 0, cooldownRemainingMs: 0 }
      },
      breakers: [
        {
          taskType: "keyword_collect",
          marketplace: "amazon.com",
          consecutiveBlocks: 3,
          pausedUntil: "2026-12-07T08:15:00.000Z",
          pausedForMs: 900_000
        }
      ],
      detailCache: {
        hits: 10,
        misses: 2,
        bySource: { keyword: { hits: 8, misses: 1 }, category: { hits: 2, misses: 1 } }
      }
    };

    const heartbeat: WorkerHeartbeatWithRuntimeInput = {
      workerId: "telemetry-worker",
      pid: process.pid,
      host: hostname(),
      startedAt: new Date().toISOString(),
      version: "1.0.0",
      runtimeMetricsJson: JSON.stringify(payload)
    };
    (store.recordWorkerHeartbeat as (input: WorkerHeartbeatWithRuntimeInput) => void)(heartbeat);

    const parsed = extractWorkerRuntimeMetrics(store.getWorkerStatus());
    expect(parsed).toEqual(payload);
  });
});
