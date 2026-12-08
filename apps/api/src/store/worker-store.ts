import { kill } from "node:process";
import { hostname } from "node:os";
import type { WorkerStatus } from "@amazon-monitor/shared";
import type { CollectionBreakerState } from "../collect-breaker.js";
import type { BrowserPoolStats } from "../amazon/browser-lease.js";
import type { DetailCacheStats } from "../amazon/detail-cache-stats.js";
import type { ProxyPoolDiagnostics } from "../amazon/proxy-pool.js";
import type { RequestPacerDiagnostics } from "../amazon/request-pacer.js";
import { ensureColumn } from "./migration-utils.js";
import { nowIso } from "./sql-utils.js";
import type { StoreDatabase } from "./store-database.js";
import type { Store, WorkerHeartbeatInput } from "./types.js";

type WorkerStoreMethods = Pick<
  Store,
  "recordWorkerHeartbeat" | "getWorkerStatus"
>;

export interface WorkerRuntimeMetricsSnapshot {
  capturedAt: string;
  browserPool: BrowserPoolStats;
  proxyPool: ProxyPoolDiagnostics;
  pacers: Record<string, RequestPacerDiagnostics>;
  breakers: CollectionBreakerState[];
  detailCache: DetailCacheStats;
}

export interface WorkerHeartbeatWithRuntimeInput extends WorkerHeartbeatInput {
  runtimeMetricsJson?: string | null;
}

export interface WorkerStatusWithRuntime extends WorkerStatus {
  runtimeMetrics?: WorkerRuntimeMetricsSnapshot | null;
}

/**
 * Freshness windows for the topbar "online / stale / offline" indicator.
 *
 * The Worker writes a row on every poll iteration (default 2s), so a gap
 * beyond `liveThresholdMs` means the Worker is alive but slow (e.g. SQLite
 * contention or a long-running job eating the main loop). Beyond
 * `staleThresholdMs` we assume the process is gone — pending jobs will never
 * drain.
 */
const LIVE_THRESHOLD_MS = 15_000;
const STALE_THRESHOLD_MS = 60_000;

export function parseWorkerRuntimeMetricsJson(raw: string | null | undefined): WorkerRuntimeMetricsSnapshot | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.capturedAt !== "string" ||
      !record.browserPool || typeof record.browserPool !== "object" ||
      !record.proxyPool || typeof record.proxyPool !== "object" ||
      !record.pacers || typeof record.pacers !== "object" ||
      !Array.isArray(record.breakers) ||
      !record.detailCache || typeof record.detailCache !== "object"
    ) {
      return null;
    }
    return parsed as WorkerRuntimeMetricsSnapshot;
  } catch {
    return null;
  }
}

export function extractWorkerRuntimeMetrics(status: WorkerStatus | null | undefined): WorkerRuntimeMetricsSnapshot | null {
  if (!status || typeof status !== "object" || !("runtimeMetrics" in status)) {
    return null;
  }
  const value = (status as WorkerStatusWithRuntime).runtimeMetrics;
  return value && typeof value === "object" ? value : null;
}

export function createWorkerStore(db: StoreDatabase): WorkerStoreMethods {
  if (db.dialect !== "postgres") {
    ensureColumn(db, "amazon_worker_heartbeat", "runtime_metrics_json", "TEXT");
  }

  const upsertStmt = db.prepare(`
    INSERT INTO amazon_worker_heartbeat
      (worker_id, pid, host, started_at, last_beat_at, version, last_job_id, last_status, runtime_metrics_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(worker_id) DO UPDATE SET
      last_beat_at = excluded.last_beat_at,
      last_job_id = excluded.last_job_id,
      last_status = excluded.last_status,
      runtime_metrics_json = COALESCE(excluded.runtime_metrics_json, amazon_worker_heartbeat.runtime_metrics_json)
  `);

  return {
    /**
     * Write or update a heart-beat row for the running Worker. `startedAt`
     * is captured on first insert only — subsequent calls keep the original
     * process start so the UI can show "uptime since". `lastJobId` /
     * `lastStatus` are advisory — `null` when the Worker hasn't touched a
     * job since startup.
     */
    recordWorkerHeartbeat(input: WorkerHeartbeatWithRuntimeInput) {
      const beat = nowIso();
      upsertStmt.run(
        input.workerId,
        input.pid,
        input.host,
        input.startedAt,
        beat,
        input.version,
        input.lastJobId ?? null,
        input.lastStatus ?? null,
        input.runtimeMetricsJson ?? null
      );
    },

    /**
     * Read the most recent heart-beat and project it into a status object the
     * topbar can render. Returns an "offline" status when no Worker has ever
     * reported — a fresh DB still needs to be flagged so the user doesn't
     * assume the system is healthy before the first beat.
     */
    getWorkerStatus(): WorkerStatusWithRuntime {
      const rows = db
        .prepare(`SELECT * FROM amazon_worker_heartbeat ORDER BY last_beat_at DESC`)
        .all() as Array<{
          worker_id: string;
          pid: number;
          host: string;
          started_at: string;
          last_beat_at: string;
          version: string;
          last_job_id: number | null;
          last_status: string | null;
          runtime_metrics_json?: string | null;
        }>;
      const firstRow = rows[0];

      if (!firstRow) {
        return {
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
        };
      }

      const localHost = hostname();
      const candidates = rows.map((candidate) => {
        const ageMs = Math.max(0, Date.now() - new Date(candidate.last_beat_at).getTime());
        // A PID is only meaningful on the API's own host. For a remote Worker,
        // freshness of its persisted heartbeat is the portable health signal.
        const pidAlive = candidate.host !== localHost || isPidAlive(candidate.pid);
        const alive = pidAlive && ageMs <= LIVE_THRESHOLD_MS;
        const stale = pidAlive && !alive && ageMs <= STALE_THRESHOLD_MS;
        return { candidate, ageMs, alive, stale, offline: !alive && !stale };
      });
      const selected = candidates.find((candidate) => candidate.alive)
        ?? candidates.find((candidate) => candidate.stale)
        ?? candidates[0];
      const row = selected.candidate;
      const { ageMs, alive, stale, offline } = selected;
      const runtimeMetrics = parseWorkerRuntimeMetricsJson(row.runtime_metrics_json);

      return {
        alive,
        stale,
        offline,
        ageMs,
        workerId: row.worker_id,
        pid: row.pid,
        host: row.host,
        startedAt: row.started_at,
        lastBeatAt: row.last_beat_at,
        version: row.version,
        lastJobId: row.last_job_id,
        lastStatus: (row.last_status as WorkerStatus["lastStatus"]) ?? null,
        ...(runtimeMetrics ? { runtimeMetrics } : {})
      };
    }
  };
}

function isPidAlive(pid: number): boolean {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ESRCH") return false;
    return true;
  }
}
