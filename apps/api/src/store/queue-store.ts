import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { getCollectionFreshness } from "./collection-freshness-store.js";
import { clampLimit, clampOffset, nowIso, withTransaction } from "./sql-utils.js";
import type { ClaimedCollectJob, CollectJob, Store } from "./types.js";

type QueueStoreMethods = Pick<
  Store,
  | "pushJob"
  | "getQueueSummary"
  | "claimNextJob"
  | "renewJobLease"
  | "isJobLeaseActive"
  | "completeJob"
  | "failJob"
  | "listJobs"
  | "getJobStatus"
  | "getCollectionFreshness"
  | "getQueueStats"
  | "recoverStuckJobs"
  | "recoverExpiredJobLeases"
  | "resetQueue"
>;

interface CollectJobRow {
  id: number;
  org_id: number;
  task_type: CollectJob["taskType"];
  target_id: number;
  date: string;
  status: CollectJob["status"];
  force_refresh: number;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  error_message: string | null;
  retry_count: number;
  next_attempt_at: string | null;
  lease_owner: string | null;
  lease_token: string | null;
  lease_expires_at: string | null;
}

export function mapCollectJob(row: CollectJobRow): CollectJob {
  return {
    id: row.id,
    orgId: row.org_id,
    taskType: row.task_type as CollectJob["taskType"],
    targetId: row.target_id,
    date: row.date,
    forceRefresh: row.force_refresh === 1,
    status: row.status as "pending" | "processing" | "completed" | "failed",
    createdAt: row.created_at,
    startedAt: row.started_at ?? null,
    completedAt: row.completed_at ?? null,
    errorMessage: row.error_message ?? null,
    retryCount: row.retry_count,
    nextAttemptAt: row.next_attempt_at ?? null
  };
}

function mapClaimedCollectJob(row: CollectJobRow): ClaimedCollectJob {
  if (!row.lease_owner || !row.lease_token || !row.lease_expires_at) {
    throw new Error(`Job ${row.id} is missing its execution lease`);
  }
  return {
    ...mapCollectJob(row),
    leaseOwner: row.lease_owner,
    leaseToken: row.lease_token,
    leaseExpiresAt: row.lease_expires_at
  };
}

function leaseExpiry(leaseDurationMs: number): string {
  return new Date(Date.now() + leaseDurationMs).toISOString();
}

function retryAt(now: string, retryAfterMs: number | undefined): string | null {
  if (retryAfterMs === undefined || !Number.isFinite(retryAfterMs)) return null;
  const delayMs = Math.max(0, Math.min(Math.floor(retryAfterMs), 60 * 60_000));
  return new Date(new Date(now).getTime() + delayMs).toISOString();
}

export function createQueueStore(db: DatabaseSync): QueueStoreMethods {
  return {
    pushJob(taskType, targetId, date, orgId = 1, options = {}) {
      const now = nowIso();
      const forceRefresh = options.forceRefresh === true ? 1 : 0;

      const activeJob = db.prepare(`
        SELECT * FROM amazon_collect_job_queue
        WHERE org_id = ? AND task_type = ? AND target_id = ? AND date = ?
          AND status IN ('pending', 'processing')
        ORDER BY force_refresh DESC, id ASC
        LIMIT 1
      `).get(orgId, taskType, targetId, date) as unknown as CollectJobRow | undefined;

      // A normal request can reuse an active forced request. A forced request
      // gets its own pending slot when a normal job is already active, so it
      // cannot silently inherit the normal job's cache policy.
      if (activeJob && (forceRefresh === 0 || activeJob.force_refresh === 1)) {
        return mapCollectJob(activeJob);
      }

      // Atomic dedup via partial unique index idx_queue_dedup_active.
      // INSERT OR IGNORE skips if a pending/processing job already exists for
      // this (task_type, target_id, date, force_refresh) — eliminates the race
      // window that the previous SELECT-then-INSERT had under concurrent calls.
      const insertStmt = db.prepare(`
        INSERT OR IGNORE INTO amazon_collect_job_queue
        (org_id, task_type, target_id, date, force_refresh, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'pending', ?)
      `);
      const result = insertStmt.run(orgId, taskType, targetId, date, forceRefresh, now);

      if (result.changes > 0) {
        const newJob = db.prepare(`
          SELECT * FROM amazon_collect_job_queue WHERE id = ?
        `).get(Number(result.lastInsertRowid)) as unknown as CollectJobRow;
        return mapCollectJob(newJob);
      }

      // Existing pending/processing job — return it
      const existing = db.prepare(`
        SELECT * FROM amazon_collect_job_queue
        WHERE org_id = ? AND task_type = ? AND target_id = ? AND date = ?
          AND force_refresh = ? AND status IN ('pending', 'processing')
        LIMIT 1
      `).get(orgId, taskType, targetId, date, forceRefresh) as unknown as CollectJobRow | undefined;

      // Defensive: rare race where the job transitioned between INSERT IGNORE
      // and SELECT. Re-attempt the insert once.
      if (!existing) {
        const retry = insertStmt.run(orgId, taskType, targetId, date, forceRefresh, now);
        if (retry.changes > 0) {
          const newJob = db.prepare(`
            SELECT * FROM amazon_collect_job_queue WHERE id = ?
          `).get(Number(retry.lastInsertRowid)) as unknown as CollectJobRow;
          return mapCollectJob(newJob);
        }
      }

      if (!existing) {
        const forcedActiveJob = db.prepare(`
          SELECT * FROM amazon_collect_job_queue
          WHERE org_id = ? AND task_type = ? AND target_id = ? AND date = ?
            AND force_refresh = 1 AND status IN ('pending', 'processing')
          LIMIT 1
        `).get(orgId, taskType, targetId, date) as unknown as CollectJobRow | undefined;
        if (forcedActiveJob) return mapCollectJob(forcedActiveJob);
        throw new Error("Unable to queue collection job");
      }
      return mapCollectJob(existing);
    },

    claimNextJob(workerId, leaseDurationMs) {
      // Use transaction to avoid race conditions between multiple workers
      db.exec("BEGIN IMMEDIATE");
      try {
        const now = nowIso();
        const job = db.prepare(`
          SELECT queued.* FROM amazon_collect_job_queue queued
          WHERE queued.status = 'pending' AND (queued.next_attempt_at IS NULL OR queued.next_attempt_at <= ?)
            AND NOT EXISTS (
              SELECT 1 FROM amazon_collect_job_queue active
              WHERE active.org_id = queued.org_id
                AND active.task_type = queued.task_type
                AND active.target_id = queued.target_id
                AND active.date = queued.date
                AND (
                  active.status = 'processing'
                  OR (active.status = 'pending' AND active.id < queued.id)
                )
                AND active.id <> queued.id
            )
          ORDER BY COALESCE(queued.next_attempt_at, queued.created_at) ASC, queued.id ASC
          LIMIT 1
        `).get(now) as unknown as CollectJobRow | undefined;

        if (job) {
          const leaseToken = randomUUID();
          const leaseExpiresAt = leaseExpiry(leaseDurationMs);
          const claimed = db.prepare(`
            UPDATE amazon_collect_job_queue
            SET status = 'processing', started_at = ?, next_attempt_at = NULL, lease_owner = ?, lease_token = ?, lease_expires_at = ?
            WHERE id = ? AND status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
          `).run(now, workerId, leaseToken, leaseExpiresAt, job.id, now);

          if (claimed.changes === 0) {
            db.exec("COMMIT");
            return null;
          }

          const updatedJob = db.prepare(`
            SELECT * FROM amazon_collect_job_queue WHERE id = ?
          `).get(job.id) as unknown as CollectJobRow;

          db.exec("COMMIT");
          return mapClaimedCollectJob(updatedJob);
        }

        db.exec("COMMIT");
        return null;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },

    renewJobLease(id, leaseOwner, leaseToken, leaseDurationMs) {
      const result = db.prepare(`
        UPDATE amazon_collect_job_queue
        SET lease_expires_at = ?
        WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_token = ? AND lease_expires_at > ?
      `).run(leaseExpiry(leaseDurationMs), id, leaseOwner, leaseToken, nowIso());
      return result.changes > 0;
    },

    isJobLeaseActive(id, leaseOwner, leaseToken) {
      const row = db.prepare(`
        SELECT 1 FROM amazon_collect_job_queue
        WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_token = ? AND lease_expires_at > ?
      `).get(id, leaseOwner, leaseToken, nowIso());
      return Boolean(row);
    },

    completeJob(id, leaseOwner, leaseToken) {
      const now = nowIso();
      const result = db.prepare(`
        UPDATE amazon_collect_job_queue
        SET status = 'completed', completed_at = ?, error_message = NULL,
          next_attempt_at = NULL, lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
        WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_token = ? AND lease_expires_at > ?
      `).run(now, id, leaseOwner, leaseToken, nowIso());
      return result.changes > 0;
    },

    failJob(id, leaseOwner, leaseToken, errorMessage, maxRetries, retryAfterMs) {
      const job = db.prepare(`
        SELECT * FROM amazon_collect_job_queue WHERE id = ?
      `).get(id) as unknown as CollectJobRow | undefined;

      if (!job) return false;
      if (job.status !== "processing" || job.lease_owner !== leaseOwner || job.lease_token !== leaseToken) return false;

      const nextRetryCount = job.retry_count + 1;
      const now = nowIso();

      if (nextRetryCount >= maxRetries) {
        const result = db.prepare(`
          UPDATE amazon_collect_job_queue
          SET status = 'failed', completed_at = ?, error_message = ?, retry_count = ?,
            next_attempt_at = NULL, lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
          WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_token = ? AND lease_expires_at > ?
        `).run(now, errorMessage, nextRetryCount, id, leaseOwner, leaseToken, nowIso());
        return result.changes > 0;
      } else {
        const nextAttemptAt = retryAt(now, retryAfterMs);
        const result = db.prepare(`
          UPDATE amazon_collect_job_queue
          SET status = 'pending', started_at = NULL, error_message = ?, retry_count = ?,
            next_attempt_at = ?, lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
          WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_token = ? AND lease_expires_at > ?
        `).run(errorMessage, nextRetryCount, nextAttemptAt, id, leaseOwner, leaseToken, nowIso());
        return result.changes > 0;
      }
    },

    getQueueSummary(orgId) {
      const rows = db.prepare(`
        SELECT task_type AS task_type,
               SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
               SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
               SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
               MIN(CASE WHEN status = 'pending' THEN created_at END) AS oldest_pending
        FROM amazon_collect_job_queue
        ${orgId === undefined ? "" : "WHERE org_id = ?"}
        GROUP BY task_type
        ORDER BY task_type
      `).all(...(orgId === undefined ? [] : [orgId])) as unknown as Array<{
        task_type: string;
        pending: number;
        processing: number;
        failed: number;
        oldest_pending: string | null;
      }>;
      const now = Date.parse(nowIso());
      return rows.map((row) => {
        const oldest = row.oldest_pending ? Date.parse(row.oldest_pending) : Number.NaN;
        return {
          taskType: row.task_type,
          pending: Number(row.pending ?? 0),
          processing: Number(row.processing ?? 0),
          failed: Number(row.failed ?? 0),
          oldestPendingMinutes: Number.isFinite(oldest) && Number.isFinite(now)
            ? Math.max(0, Math.round((now - oldest) / 60_000))
            : null,
          oldestPendingAt: row.oldest_pending ?? null
        };
      });
    },

    listJobs(limit = 50, offset = 0, orgId) {
      const clamped = clampLimit(limit) || 50;
      const off = clampOffset(offset);
      const rows = db.prepare(`
        SELECT * FROM amazon_collect_job_queue
        ${orgId === undefined ? "" : "WHERE org_id = ?"}
        ORDER BY id DESC
        LIMIT ? OFFSET ?
      `).all(...(orgId === undefined ? [clamped, off] : [orgId, clamped, off])) as unknown as CollectJobRow[];
      return rows.map(mapCollectJob);
    },

    getJobStatus(id, orgId) {
      const row = orgId === undefined
        ? db.prepare("SELECT * FROM amazon_collect_job_queue WHERE id = ?").get(id)
        : db.prepare("SELECT * FROM amazon_collect_job_queue WHERE id = ? AND org_id = ?").get(id, orgId);
      return row ? mapCollectJob(row as unknown as CollectJobRow) : null;
    },

    getCollectionFreshness(orgId) {
      return getCollectionFreshness(db, orgId);
    },

    resetQueue() {
      db.exec(`DELETE FROM amazon_collect_job_queue`);
    },

    /**
     * Snapshot of queue health for the dashboard indicator. Cheap aggregate
     * query — used by `/api/collect/queue-stats` to render the topbar badge
     * without paging through the full job list.
     */
    getQueueStats(orgId) {
      // pending/processing 是活跃工作面，数量小且走 (status, id) 索引精确计数；
      // completed/failed 只用于徽标展示，用索引前缀计数避免全表扫描。
      // （队列表由 runtime-pruner 修剪，终态行总量有上限，但索引计数仍更省。）
      const countByStatus = (status: string) => {
        const row = orgId === undefined
          ? db.prepare("SELECT COUNT(*) AS total FROM amazon_collect_job_queue WHERE status = ?").get(status)
          : db.prepare("SELECT COUNT(*) AS total FROM amazon_collect_job_queue WHERE org_id = ? AND status = ?").get(orgId, status);
        return (row as { total: number } | undefined)?.total ?? 0;
      };

      const oldest = db.prepare(`
        SELECT created_at FROM amazon_collect_job_queue
        WHERE status = 'pending' AND (? IS NULL OR org_id = ?)
        ORDER BY created_at ASC
        LIMIT 1
      `).get(orgId ?? null, orgId ?? null) as { created_at: string } | undefined;

      const oldestPendingAgeMs = oldest
        ? Math.max(0, Date.now() - new Date(oldest.created_at).getTime())
        : 0;

      return {
        pendingCount: countByStatus("pending"),
        processingCount: countByStatus("processing"),
        completedRecentCount: countByStatus("completed"),
        failedRecentCount: countByStatus("failed"),
        oldestPendingAgeMs
      };
    },

    /** Recover only legacy pre-lease processing rows during the upgrade. */
    recoverStuckJobs(reason: string): number[] {
      const stuck = db.prepare(`
        SELECT id FROM amazon_collect_job_queue
        WHERE status = 'processing' AND lease_token IS NULL
        ORDER BY id ASC
        LIMIT 1000
      `).all() as Array<{ id: number }>;

      if (stuck.length === 0) return [];

      const now = nowIso();
      const ids = stuck.map((row) => row.id);
      const placeholders = ids.map(() => "?").join(",");

      // Single batch UPDATE replaces the per-row loop — within a transaction
      // the SELECT/UPDATE is atomic, so every selected id transitions.
      withTransaction(db, () => {
        db.prepare(`
          UPDATE amazon_collect_job_queue
          SET status = 'failed', completed_at = ?, error_message = ?,
            next_attempt_at = NULL, lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
          WHERE id IN (${placeholders}) AND status = 'processing' AND lease_token IS NULL
        `).run(now, reason, ...ids);
      });

      // Re-query which ids actually landed in 'failed' (defensive against
      // a concurrent status change between SELECT and UPDATE).
      const recoveredRows = db.prepare(`
        SELECT id FROM amazon_collect_job_queue
        WHERE id IN (${placeholders}) AND status = 'failed' AND completed_at = ? AND error_message = ?
      `).all(...ids, now, reason) as Array<{ id: number }>;

      return recoveredRows.map((row) => row.id);
    },

    /**
     * Periodically recover jobs stuck in 'processing' beyond the stale
     * threshold. Unlike recoverStuckJobs (which runs at startup and marks
     * everything failed), this runs at runtime and marks jobs back to
     * 'pending' so they can be retried — unless retry_count is already
     * exhausted, in which case they go to 'failed'.
     */
    recoverExpiredJobLeases(maxRetries) {
      const now = nowIso();
      const stuck = db.prepare(`
        SELECT id, retry_count, lease_token FROM amazon_collect_job_queue
        WHERE status = 'processing' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?
        ORDER BY id ASC
        LIMIT 100
      `).all(now) as Array<{ id: number; retry_count: number; lease_token: string }>;

      if (stuck.length === 0) return [];

      const recovered: number[] = [];

      withTransaction(db, () => {
        for (const job of stuck) {
          // Re-check the expiry as well as the token. A lease can be renewed
          // after the candidate snapshot was read, so status/token alone are
          // not sufficient to prove that this recovery still owns the row.
          const row = db.prepare(`
            SELECT status, retry_count, lease_token, lease_expires_at
            FROM amazon_collect_job_queue WHERE id = ?
          `).get(job.id) as {
            status: string;
            retry_count: number;
            lease_token: string | null;
            lease_expires_at: string | null;
          } | undefined;

          if (
            !row ||
            row.status !== "processing" ||
            row.lease_token !== job.lease_token ||
            !row.lease_expires_at ||
            row.lease_expires_at > now
          ) continue;

          const nextRetry = row.retry_count + 1;
          if (nextRetry >= maxRetries) {
            const result = db.prepare(`
              UPDATE amazon_collect_job_queue
              SET status = 'failed', completed_at = ?, error_message = ?, retry_count = ?,
                next_attempt_at = NULL, lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
              WHERE id = ? AND status = 'processing' AND lease_token = ? AND lease_expires_at <= ?
            `).run(now, "任务租约已过期，已自动回收", nextRetry, job.id, job.lease_token, now);
            if (result.changes > 0) recovered.push(job.id);
          } else {
            const result = db.prepare(`
              UPDATE amazon_collect_job_queue
              SET status = 'pending', started_at = NULL, error_message = ?, retry_count = ?,
                next_attempt_at = NULL, lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
              WHERE id = ? AND status = 'processing' AND lease_token = ? AND lease_expires_at <= ?
            `).run("任务租约已过期，已自动回收，准备重试", nextRetry, job.id, job.lease_token, now);
            if (result.changes > 0) recovered.push(job.id);
          }
        }
      });

      return recovered;
    }
  };
}
