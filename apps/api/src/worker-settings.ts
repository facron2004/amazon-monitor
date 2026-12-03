import { intEnv } from "./amazon/config.js";

export interface WorkerSettings {
  maxRetries: number;
  pollIntervalMs: number;
  concurrency: number;
  jobTimeoutMs: number;
  heartbeatIntervalMs: number;
  reaperIntervalMs: number;
  leaseDurationMs: number;
  drainTimeoutMs: number;
  verboseLog: boolean;
}

/**
 * Worker queue tunables. Kept in one place so `/api/collectors/limits` can report
 * the same numbers the worker actually runs with, instead of a second copy.
 */
export function workerSettings(): WorkerSettings {
  const heartbeatIntervalMs = intEnv("AMAZON_WORKER_HEARTBEAT_MS", 5000, 1000, 60000);
  return {
    maxRetries: intEnv("AMAZON_COLLECT_MAX_RETRIES", 3, 0, 10),
    pollIntervalMs: intEnv("AMAZON_COLLECT_POLL_INTERVAL_MS", 2000, 100, 60000),
    concurrency: intEnv("AMAZON_WORKER_CONCURRENCY", 2, 1, 10),
    jobTimeoutMs: intEnv("AMAZON_WORKER_JOB_TIMEOUT_MS", 10 * 60 * 1000, 0, 60 * 60 * 1000),
    heartbeatIntervalMs,
    reaperIntervalMs: intEnv("AMAZON_WORKER_REAPER_INTERVAL_MS", 30000, 5000, 300000),
    leaseDurationMs: intEnv("AMAZON_WORKER_LEASE_MS", 60_000, heartbeatIntervalMs * 2, 30 * 60 * 1000),
    drainTimeoutMs: intEnv("AMAZON_WORKER_DRAIN_TIMEOUT_MS", 30_000, 1000, 5 * 60 * 1000),
    verboseLog: process.env.AMAZON_WORKER_VERBOSE_LOG !== "false"
  };
}
