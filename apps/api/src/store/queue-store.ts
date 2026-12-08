import type { StoreDatabase, StoreStatement } from "./store-database.js";
import type { CollectorTargetCatalog } from "@amazon-monitor/shared";
import { randomUUID } from "node:crypto";
import { getCollectionFreshness } from "./collection-freshness-store.js";
import { buildWhere, clampLimit, clampOffset, jsonArraySql, nowIso, whereEq, withTransaction } from "./sql-utils.js";
import type { ClaimedCollectJob, CollectJob, Store } from "./types.js";

type QueueStoreMethods = Pick<
  Store,
  | "pushJob"
  | "pushJobs"
  | "getQueueSummary"
  | "claimNextJob"
  | "renewJobLease"
  | "renewJobLeases"
  | "isJobLeaseActive"
  | "completeJob"
  | "failJob"
  | "cancelJob"
  | "retryJob"
  | "listJobs"
  | "listJobsPage"
  | "getJobStatus"
  | "getCollectionFreshness"
  | "getQueueStats"
  | "recoverStuckJobs"
  | "recoverExpiredJobLeases"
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

function queueCatalogJoins(activeProductsOnly: boolean): string {
  return `
    LEFT JOIN amazon_keyword_monitor keyword ON keyword.id = q.target_id AND keyword.org_id = q.org_id AND q.task_type = 'keyword'
    LEFT JOIN amazon_bestseller_category_monitor category ON category.id = q.target_id AND category.org_id = q.org_id AND q.task_type = 'category'
    LEFT JOIN own_products product ON product.id = q.target_id AND product.org_id = q.org_id AND q.task_type = 'review_voc'
      ${activeProductsOnly ? "AND product.status = 'active'" : ""}`;
}

export function mapCollectJob(row: CollectJobRow): CollectJob {
  return {
    id: row.id,
    orgId: row.org_id,
    taskType: row.task_type as CollectJob["taskType"],
    targetId: row.target_id,
    date: row.date,
    forceRefresh: row.force_refresh === 1,
    status: row.status as "pending" | "processing" | "completed" | "failed" | "cancelled",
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

function queueTargetKey(orgId: number, targetId: number): string {
  return `${orgId}:${targetId}`;
}

export function createQueueStore(db: StoreDatabase): QueueStoreMethods {
  let claimStatement: StoreStatement | undefined;
  let readyJobsStatement: StoreStatement | undefined;
  let insertJobStatement: StoreStatement | undefined;
  let findBulkJobsStatement: StoreStatement | undefined;
  let insertBulkJobsStatement: StoreStatement | undefined;
  let findExpiredLeaseStatement: StoreStatement | undefined;
  let recoverExpiredLeasesStatement: StoreStatement | undefined;
  let renewLeasesStatement: StoreStatement | undefined;
  let activeLeaseStatement: StoreStatement | undefined;
  let failJobStatement: StoreStatement | undefined;
  const legacyJobCondition = "status = 'processing' AND lease_token IS NULL";
  const expiredLeaseCondition = "status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at <> '' AND lease_expires_at <= ?";
  const postgres = db.dialect === "postgres";
  const activeJobCondition = "status IN ('pending', 'processing')";
  const bulkTargetsSql = `WITH targets AS (
    SELECT CAST(value ->> 'id' AS bigint) AS target_id,
      CAST(value ->> 'orgId' AS bigint) AS org_id,
      CAST(value ->> 'position' AS integer) AS position
    FROM ${jsonArraySql(db, "?", true)}
  )`;
  const activeTargetCondition = `org_id = targets.org_id AND task_type = ?
    AND target_id = targets.target_id AND date = ? AND ${activeJobCondition} AND force_refresh >= ?`;
  const insertJobSql = `INSERT INTO amazon_collect_job_queue
    (org_id, task_type, target_id, date, force_refresh, status, created_at)`;
  // Keep the worker's clock and allow for time spent selecting the PostgreSQL row.
  const claimLeaseExpirySql = postgres
    ? `to_char((CAST(? AS timestamptz) + (clock_timestamp() - transaction_timestamp())) AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
    : "?";
  const readyJobsCondition = `(
    EXISTS (SELECT 1 FROM amazon_collect_job_queue WHERE status = 'pending' AND next_attempt_at IS NULL)
    OR EXISTS (SELECT 1 FROM amazon_collect_job_queue WHERE status = 'pending' AND next_attempt_at <= ?)
  )`;
  // Use the retry-time index before traversing the claim-order index when nothing is due.
  const queueHasReadyJobsSql = postgres ? `AND ${readyJobsCondition}` : "";
  // SQLite otherwise prefers the status index and sorts the eligible rows before LIMIT 1.
  const claimOrderIndexHint = postgres ? "" : "INDEXED BY idx_queue_pending_claim_order";

  function hasActiveJobLease(id: number, leaseOwner: string, leaseToken: string, now: string): boolean {
    activeLeaseStatement ??= db.prepare(`SELECT 1 FROM amazon_collect_job_queue
      WHERE id = ? AND status = 'processing' AND lease_owner = ? AND lease_token = ? AND lease_expires_at > ?`);
    return Boolean(activeLeaseStatement.get(id, leaseOwner, leaseToken, now));
  }

  function claimQueuedJob(workerId: string, leaseDurationMs: number): ClaimedCollectJob | null {
    const now = nowIso();
    claimStatement ??= db.prepare(`WITH candidate AS (
          SELECT queued.id FROM amazon_collect_job_queue queued ${claimOrderIndexHint}
          WHERE queued.status = 'pending' AND (queued.next_attempt_at IS NULL OR queued.next_attempt_at <= ?)
            ${queueHasReadyJobsSql}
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
          ${postgres ? "FOR UPDATE OF queued SKIP LOCKED" : ""}
        )
        UPDATE amazon_collect_job_queue
        SET status = 'processing', started_at = ?, next_attempt_at = NULL, lease_owner = ?, lease_token = ?, lease_expires_at = ${claimLeaseExpirySql}
        WHERE id = (SELECT id FROM candidate) AND status = 'pending'
          AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
        RETURNING *`);
    const row = claimStatement.get(
      ...(postgres ? [now, now] : [now]), now, workerId, randomUUID(), leaseExpiry(leaseDurationMs), now
    ) as unknown as CollectJobRow | undefined;
    return row ? mapClaimedCollectJob(row) : null;
  }

  const pushJob: QueueStoreMethods["pushJob"] = (taskType, targetId, date, orgId = 1, options = {}) => {
    const now = nowIso();
    const forceRefresh = options.forceRefresh === true ? 1 : 0;

    const activeJob = db.prepare(`
      SELECT * FROM amazon_collect_job_queue
      WHERE org_id = ? AND task_type = ? AND target_id = ? AND date = ?
        AND status IN ('pending', 'processing')
      ORDER BY force_refresh DESC, id ASC
      LIMIT 1
    `).get(orgId, taskType, targetId, date) as unknown as CollectJobRow | undefined;

    // A forced request gets its own slot when a normal job is already active.
    if (activeJob && (forceRefresh === 0 || activeJob.force_refresh === 1)) {
      return mapCollectJob(activeJob);
    }

    // The active unique index handles concurrent requests for the same slot.
    insertJobStatement ??= db.prepare(`${insertJobSql}
      VALUES (?, ?, ?, ?, ?, 'pending', ?)
      ON CONFLICT DO NOTHING RETURNING *
    `);
    const insertParams = [orgId, taskType, targetId, date, forceRefresh, now];
    const inserted = insertJobStatement.get(...insertParams) as unknown as CollectJobRow | undefined;
    if (inserted) return mapCollectJob(inserted);

    const existing = db.prepare(`
        SELECT * FROM amazon_collect_job_queue
        WHERE org_id = ? AND task_type = ? AND target_id = ? AND date = ?
          AND force_refresh = ? AND status IN ('pending', 'processing')
        LIMIT 1
    `).get(orgId, taskType, targetId, date, forceRefresh) as unknown as CollectJobRow | undefined;
    if (existing) return mapCollectJob(existing);

    // A conflicting job can finish before the lookup. Try inserting once more.
    const retry = insertJobStatement.get(...insertParams) as unknown as CollectJobRow | undefined;
    if (retry) return mapCollectJob(retry);

    const forcedActiveJob = db.prepare(`
      SELECT * FROM amazon_collect_job_queue
      WHERE org_id = ? AND task_type = ? AND target_id = ? AND date = ?
        AND force_refresh = 1 AND status IN ('pending', 'processing')
      LIMIT 1
    `).get(orgId, taskType, targetId, date) as unknown as CollectJobRow | undefined;
    if (forcedActiveJob) return mapCollectJob(forcedActiveJob);
    throw new Error("Unable to queue collection job");
  };

  return {
    pushJob,

    pushJobs(taskType, targets, date, options = {}) {
      if (targets.length === 0) return [];
      if (targets.length === 1) {
        const [target] = targets;
        return [pushJob(taskType, target.id, date, target.orgId, options)];
      }
      const forceRefresh = options.forceRefresh === true ? 1 : 0;
      const keys = targets.map((target) => queueTargetKey(target.orgId, target.id));
      const uniqueTargets = [...new Map(targets.map((target, index) => [keys[index], target])).values()];
      const jobs = new Map<string, CollectJob>();
      const encodeTargets = (items: typeof uniqueTargets) => JSON.stringify(items.map(({ id, orgId }, position) => ({ id, orgId, position })));
      const addJobs = (rows: CollectJobRow[]) => {
        for (const row of rows) jobs.set(queueTargetKey(row.org_id, row.target_id), mapCollectJob(row));
      };
      const unresolvedTargets = () => uniqueTargets.filter(({ id, orgId }) => !jobs.has(queueTargetKey(orgId, id)));
      const findBulkJobs = findBulkJobsStatement ??= db.prepare(`${bulkTargetsSql}
        SELECT queued.* FROM targets CROSS JOIN amazon_collect_job_queue queued
        WHERE queued.id = (
          SELECT id FROM amazon_collect_job_queue
          WHERE ${activeTargetCondition}
          ORDER BY force_refresh DESC, id ASC LIMIT 1
        )`);
      addJobs(findBulkJobs.all(encodeTargets(uniqueTargets), taskType, date, forceRefresh) as unknown as CollectJobRow[]);
      const missing = unresolvedTargets();
      if (missing.length > 0) {
        withTransaction(db, () => {
          // Overlapping PostgreSQL batches can acquire unique-index entries in different target orders.
          if (postgres) {
            db.prepare("SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':' || ?, 0))")
              .get(`collection-queue:${taskType}:${date}`);
          }
          insertBulkJobsStatement ??= db.prepare(`${bulkTargetsSql}
            ${insertJobSql}
            SELECT org_id, ?, target_id, ?, ?, 'pending', ? FROM targets
            WHERE NOT EXISTS (SELECT 1 FROM amazon_collect_job_queue WHERE ${activeTargetCondition})
            ORDER BY position
            ON CONFLICT DO NOTHING RETURNING *`);
          addJobs(insertBulkJobsStatement.all(
            encodeTargets(missing), taskType, date, forceRefresh, nowIso(), taskType, date, forceRefresh
          ) as unknown as CollectJobRow[]);
          const skipped = unresolvedTargets();
          if (skipped.length > 0) {
            addJobs(findBulkJobs.all(encodeTargets(skipped), taskType, date, forceRefresh) as unknown as CollectJobRow[]);
            for (const { id, orgId } of unresolvedTargets()) {
              jobs.set(queueTargetKey(orgId, id), pushJob(taskType, id, date, orgId, options));
            }
          }
        });
      }
      return keys.map((key) => jobs.get(key)!);
    },

    claimNextJob(workerId, leaseDurationMs) {
      if (postgres) {
        return claimQueuedJob(workerId, leaseDurationMs);
      }

      // An idle poll can read committed data without waiting for the SQLite writer.
      readyJobsStatement ??= db.prepare(`SELECT 1 WHERE ${readyJobsCondition}`);
      if (!readyJobsStatement.get(nowIso())) return null;

      // Take SQLite's write lock before computing the eligibility and lease timestamps.
      db.exec("BEGIN IMMEDIATE");
      try {
        const job = claimQueuedJob(workerId, leaseDurationMs);
        db.exec("COMMIT");
        return job;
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

    renewJobLeases(workerId, leases, leaseDurationMs) {
      if (leases.length === 0) return new Map();
      const now = Date.now();
      const expiresAt = new Date(now + leaseDurationMs).toISOString();
      renewLeasesStatement ??= db.prepare(`
        WITH renewals AS (
          SELECT CAST(value ->> 'id' AS bigint) AS job_id, value ->> 'leaseToken' AS token
          FROM ${jsonArraySql(db, "?", true)}
        )
        UPDATE amazon_collect_job_queue AS job
        SET lease_expires_at = ?
        FROM renewals
        WHERE job.id = renewals.job_id AND job.status = 'processing'
          AND job.lease_owner = ? AND job.lease_token = renewals.token AND job.lease_expires_at > ?
        RETURNING id, lease_token
      `);
      const rows = renewLeasesStatement.all(
        JSON.stringify(leases.map(({ id, leaseToken }) => ({ id, leaseToken }))),
        expiresAt, workerId, new Date(now).toISOString()
      ) as Array<{ id: number; lease_token: string }>;
      return new Map(rows.map((row) => [row.id, row.lease_token]));
    },

    isJobLeaseActive(id, leaseOwner, leaseToken) {
      return hasActiveJobLease(id, leaseOwner, leaseToken, nowIso());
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
      const now = nowIso();
      // Rejected failures can return without taking SQLite's writer lock.
      if (!postgres && !hasActiveJobLease(id, leaseOwner, leaseToken, now)) return false;
      const exhausted = "job.retry_count + 1 >= failure.max_retries";
      failJobStatement ??= db.prepare(`
        WITH failure AS (
          SELECT CAST(? AS DOUBLE PRECISION) AS max_retries, CAST(? AS text) AS failed_at,
                 CAST(? AS text) AS next_attempt_at
        )
        UPDATE amazon_collect_job_queue AS job
        SET status = CASE WHEN ${exhausted} THEN 'failed' ELSE 'pending' END,
            started_at = CASE WHEN ${exhausted} THEN job.started_at ELSE NULL END,
            completed_at = CASE WHEN ${exhausted} THEN failure.failed_at ELSE job.completed_at END,
            next_attempt_at = CASE WHEN ${exhausted} THEN NULL ELSE failure.next_attempt_at END,
            error_message = ?, retry_count = job.retry_count + 1,
            lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
        FROM failure
        WHERE job.id = ? AND job.status = 'processing' AND job.lease_owner = ?
          AND job.lease_token = ? AND job.lease_expires_at > failure.failed_at
      `);
      return failJobStatement.run(maxRetries, now, retryAt(now, retryAfterMs), errorMessage, id, leaseOwner, leaseToken).changes > 0;
    },

    getQueueSummary(orgId) {
      const now = nowIso();
      const rows = db.prepare(`
        SELECT task_type AS task_type,
               SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
               SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
               SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
               MIN(CASE WHEN status = 'pending' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) THEN created_at END) AS oldest_pending,
               SUM(CASE WHEN status = 'pending' AND next_attempt_at > ? THEN 1 ELSE 0 END) AS retry_backoff_count,
               MIN(CASE WHEN status = 'pending' AND next_attempt_at > ? THEN next_attempt_at END) AS next_retry_at
        FROM amazon_collect_job_queue
        ${orgId === undefined ? "" : "WHERE org_id = ?"}
        GROUP BY task_type
        ORDER BY task_type
      `).all(now, now, now, ...(orgId === undefined ? [] : [orgId])) as unknown as Array<{
        task_type: string;
        pending: number;
        processing: number;
        failed: number;
        oldest_pending: string | null;
        retry_backoff_count: number;
        next_retry_at: string | null;
      }>;
      const nowMs = Date.parse(now);
      return rows.map((row) => {
        const oldest = row.oldest_pending ? Date.parse(row.oldest_pending) : Number.NaN;
        return {
          taskType: row.task_type,
          pending: Number(row.pending ?? 0),
          processing: Number(row.processing ?? 0),
          failed: Number(row.failed ?? 0),
          oldestPendingMinutes: Number.isFinite(oldest) && Number.isFinite(nowMs)
            ? Math.max(0, Math.round((nowMs - oldest) / 60_000))
            : null,
          oldestPendingAt: row.oldest_pending ?? null,
          retryBackoffCount: Number(row.retry_backoff_count ?? 0),
          nextRetryAt: row.next_retry_at ?? null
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

    listJobsPage(input) {
      const limit = clampLimit(input.limit) || 50;
      const offset = clampOffset(input.offset);
      const query = input.query?.trim().toLocaleLowerCase() ?? "";
      const targetJoins = query ? `${queueCatalogJoins(false)}
        LEFT JOIN amazon_competitor_pool competitor ON competitor.id = q.target_id AND competitor.org_id = q.org_id AND q.task_type = 'competitor_voc'
        LEFT JOIN data_source_configs source ON source.id = q.target_id AND source.org_id = q.org_id AND q.task_type = 'data_source_sync'` : "";
      const search = query ? {
        clause: `(CAST(q.id AS TEXT) LIKE ? OR CAST(q.target_id AS TEXT) LIKE ? OR q.date LIKE ?
          OR LOWER(COALESCE(q.error_message, '')) LIKE ?
          OR LOWER(COALESCE(keyword.keyword, category.name, product.sku, product.asin, competitor.asin, source.name, '')) LIKE ?)`,
        params: Array.from({ length: 5 }, () => `%${query}%`)
      } : null;
      const filters = [whereEq("q.org_id", input.orgId), whereEq("q.status", input.status), whereEq("q.task_type", input.taskType)];
      const where = buildWhere(...filters, search);
      const prioritizeFailures = input.sort === "failures" && input.status === undefined;
      const order = input.sort === "oldest"
        ? "q.id ASC"
        : prioritizeFailures
          ? "CASE WHEN q.status = 'failed' THEN 0 ELSE 1 END, q.id DESC"
          : "q.id DESC";
      const filteredQueue = `FROM amazon_collect_job_queue q ${targetJoins} ${where.sql}`;
      // Search matches are shared by the count and the page. Load the full rows after paging.
      const matches = query ? `matched_jobs AS MATERIALIZED (
          SELECT q.id, q.status ${filteredQueue}
        ),` : "";
      const countSource = query ? "FROM matched_jobs q" : filteredQueue;
      // Neither status group can contribute more than offset + limit rows to this page.
      const groups = !query && prioritizeFailures
        ? ["q.status = 'failed'", "q.status <> 'failed'"].map((clause) => buildWhere(...filters, { clause }))
        : [];
      const pageSource = groups.length ? `FROM (${groups.map((group) => `
        SELECT * FROM (
          SELECT q.* FROM amazon_collect_job_queue q ${group.sql} ORDER BY q.id DESC LIMIT ?
        ) AS status_group
      `).join(" UNION ALL ")}) q` : countSource;
      const pageParams = groups.length
        ? groups.flatMap((group) => [...group.params, offset + limit])
        : query ? [] : where.params;
      const params = [...(query ? where.params : []), ...pageParams, limit, offset, ...(query ? [] : where.params)];
      const pageJoin = query
        ? "LEFT JOIN job_page p ON 1 = 1 LEFT JOIN amazon_collect_job_queue q ON q.id = p.id"
        : "LEFT JOIN job_page q ON 1 = 1";
      const catalogColumns = input.includeTargets ? `,
        COALESCE(keyword.keyword, category.name, product.sku) AS target_name,
        COALESCE(keyword.marketplace, category.marketplace, product.marketplace) AS target_marketplace,
        product.asin AS target_asin` : "";
      const rows = db.prepare(`WITH ${matches} job_page AS MATERIALIZED (
          SELECT ${query ? "q.id" : "q.*"} ${pageSource} ORDER BY ${order} LIMIT ? OFFSET ?
        ), job_count AS (
          SELECT COUNT(*) AS total ${countSource}
        )
        SELECT q.*, job_count.total AS page_total ${catalogColumns}
        FROM job_count ${pageJoin}
        ${input.includeTargets ? queueCatalogJoins(true) : ""}
        ORDER BY ${order}`
      ).all(...params) as unknown as Array<(CollectJobRow | { id: null }) & {
        page_total: number;
        target_name?: string | null;
        target_marketplace?: string | null;
        target_asin?: string | null;
      }>;
      const targets: CollectorTargetCatalog | undefined = input.includeTargets ? { keywords: [], categories: [], products: [] } : undefined;
      const seenTargets = new Set<string>();
      const jobs: CollectJob[] = [];
      for (const row of rows) {
        if (row.id === null) continue;
        jobs.push(mapCollectJob(row));
        if (!targets || row.target_name == null || row.target_marketplace == null) continue;
        const targetKey = `${row.task_type}:${row.target_id}`;
        if (seenTargets.has(targetKey)) continue;
        seenTargets.add(targetKey);
        const metadata = { id: row.target_id, marketplace: row.target_marketplace };
        if (row.task_type === "keyword") targets.keywords.push({ ...metadata, keyword: row.target_name });
        else if (row.task_type === "category") targets.categories.push({ ...metadata, name: row.target_name });
        else if (row.task_type === "review_voc") targets.products.push({ ...metadata, sku: row.target_name, asin: row.target_asin ?? "" });
      }
      return {
        jobs,
        total: Number(rows[0]?.page_total ?? 0),
        limit,
        offset,
        ...(targets ? { targets } : {})
      };
    },

    cancelJob(id, orgId) {
      const existing = db.prepare("SELECT * FROM amazon_collect_job_queue WHERE id = ? AND org_id = ?").get(id, orgId) as unknown as CollectJobRow | undefined;
      if (!existing) return null;
      if (["completed", "failed", "cancelled"].includes(existing.status)) return mapCollectJob(existing);
      const now = nowIso();
      // Clearing the lease makes any late worker completion/lease renewal fail.
      // The active runner observes that loss and aborts before its next commit.
      const result = db.prepare(`UPDATE amazon_collect_job_queue
        SET status = 'cancelled', completed_at = ?, error_message = '用户取消采集任务',
            next_attempt_at = NULL, lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
        WHERE id = ? AND org_id = ? AND status IN ('pending', 'processing')`).run(now, id, orgId);
      if (result.changes === 0) return mapCollectJob(db.prepare("SELECT * FROM amazon_collect_job_queue WHERE id = ? AND org_id = ?").get(id, orgId) as unknown as CollectJobRow);
      const row = db.prepare("SELECT * FROM amazon_collect_job_queue WHERE id = ? AND org_id = ?").get(id, orgId) as unknown as CollectJobRow;
      return mapCollectJob(row);
    },

    retryJob(id, orgId) {
      const existing = db.prepare("SELECT * FROM amazon_collect_job_queue WHERE id = ? AND org_id = ?").get(id, orgId) as unknown as CollectJobRow | undefined;
      if (!existing || !["failed", "cancelled"].includes(existing.status)) return null;
      // Keep the terminal row for audit/history and enqueue a fresh attempt.
      return pushJob(existing.task_type, existing.target_id, existing.date, orgId, { forceRefresh: existing.force_refresh === 1 });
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

    /**
     * Snapshot of queue health for the dashboard indicator. Cheap aggregate
     * query — used by `/api/collect/queue-stats` to render the topbar badge
     * without paging through the full job list.
     */
    getQueueStats(orgId) {
      // Keep every aggregate in one database call. A retry scheduled for the
      // future is not yet waiting for a Worker, so it has separate backoff fields.
      const where = buildWhere({ clause: "status = ?" }, whereEq("org_id", orgId));
      const countSql = `SELECT COUNT(*) FROM amazon_collect_job_queue ${where.sql}`;
      const statuses = ["pending", "processing", "completed", "failed"];
      const now = nowIso();
      const stats = db.prepare(`
        SELECT (${countSql}) AS pending_count,
          (${countSql}) AS processing_count,
          (${countSql}) AS completed_count,
          (${countSql}) AS failed_count,
          (SELECT created_at FROM amazon_collect_job_queue ${where.sql}
            AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
            ORDER BY created_at ASC LIMIT 1) AS oldest_pending_at,
          (SELECT COUNT(*) FROM amazon_collect_job_queue ${where.sql}
            AND next_attempt_at > ?) AS retry_backoff_count,
          (SELECT MIN(next_attempt_at) FROM amazon_collect_job_queue ${where.sql}
            AND next_attempt_at > ?) AS next_retry_at
      `).get(
        ...statuses.flatMap((status) => [status, ...where.params]),
        "pending", ...where.params, now,
        "pending", ...where.params, now,
        "pending", ...where.params, now
      ) as {
        pending_count: number;
        processing_count: number;
        completed_count: number;
        failed_count: number;
        oldest_pending_at: string | null;
        retry_backoff_count: number;
        next_retry_at: string | null;
      };

      return {
        pendingCount: stats.pending_count,
        processingCount: stats.processing_count,
        completedRecentCount: stats.completed_count,
        failedRecentCount: stats.failed_count,
        oldestPendingAgeMs: stats.oldest_pending_at === null
          ? 0
          : Math.max(0, Date.now() - new Date(stats.oldest_pending_at).getTime()),
        retryBackoffCount: Number(stats.retry_backoff_count ?? 0),
        nextRetryAt: stats.next_retry_at ?? null
      };
    },

    /** Recover only legacy pre-lease processing rows during the upgrade. */
    recoverStuckJobs(reason: string): number[] {
      if (!postgres && !db.prepare(
        `SELECT 1 FROM amazon_collect_job_queue WHERE ${legacyJobCondition} LIMIT 1`
      ).get()) {
        return [];
      }

      const rows = db.prepare(`
        WITH candidates AS MATERIALIZED (
          SELECT id FROM amazon_collect_job_queue
          WHERE ${legacyJobCondition}
          ORDER BY id ASC LIMIT 1000
          ${postgres ? "FOR UPDATE" : ""}
        )
        UPDATE amazon_collect_job_queue
        SET status = 'failed', completed_at = ?, error_message = ?,
            next_attempt_at = NULL, lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
        WHERE id IN (SELECT id FROM candidates) AND ${legacyJobCondition}
        RETURNING id
      `).all(nowIso(), reason) as Array<{ id: number }>;
      return rows.map((row) => row.id).sort((a, b) => a - b);
    },

    /** Recover expired execution leases, leaving legacy rows for startup recovery. */
    recoverExpiredJobLeases(maxRetries) {
      const nowMs = Date.now();
      const now = new Date(nowMs).toISOString();
      // An empty SQLite UPDATE would still contend for the writer lock.
      if (!postgres) {
        findExpiredLeaseStatement ??= db.prepare(
          `SELECT 1 FROM amazon_collect_job_queue WHERE ${expiredLeaseCondition} LIMIT 1`
        );
        if (!findExpiredLeaseStatement.get(now)) return [];
      }

      const staggeredRetryTimes = [1_000, 2_000, 3_000, 4_000, 5_000].map(
        (delayMs) => new Date(nowMs + delayMs).toISOString()
      );
      recoverExpiredLeasesStatement ??= db.prepare(`
        WITH locked_candidates AS MATERIALIZED (
          SELECT id AS candidate_id, lease_token AS candidate_token,
                 COALESCE(retry_count, 0) + 1 >= CAST(? AS DOUBLE PRECISION) AS exhausted
          FROM amazon_collect_job_queue
          WHERE ${expiredLeaseCondition}
          ORDER BY id ASC LIMIT 100
          ${postgres ? "FOR UPDATE SKIP LOCKED" : ""}
        ),
        candidates AS (
          SELECT candidate_id, candidate_token, exhausted,
                 (ROW_NUMBER() OVER (ORDER BY candidate_id ASC) - 1) % 5 AS retry_slot
          FROM locked_candidates
        )
        UPDATE amazon_collect_job_queue AS job
        SET status = CASE WHEN candidates.exhausted THEN 'failed' ELSE 'pending' END,
            started_at = CASE WHEN candidates.exhausted THEN job.started_at ELSE NULL END,
            completed_at = CASE WHEN candidates.exhausted THEN ? ELSE job.completed_at END,
            error_message = CASE WHEN candidates.exhausted THEN ? ELSE ? END,
            retry_count = COALESCE(job.retry_count, 0) + 1,
            next_attempt_at = CASE
              WHEN candidates.exhausted THEN NULL
              WHEN candidates.retry_slot = 0 THEN ?
              WHEN candidates.retry_slot = 1 THEN ?
              WHEN candidates.retry_slot = 2 THEN ?
              WHEN candidates.retry_slot = 3 THEN ?
              ELSE ?
            END,
            lease_owner = NULL, lease_token = NULL, lease_expires_at = NULL
        FROM candidates
        WHERE job.id = candidates.candidate_id AND job.lease_token = candidates.candidate_token
          AND job.status = 'processing' AND job.lease_expires_at <= ?
        RETURNING id
      `);
      const rows = recoverExpiredLeasesStatement.all(
        maxRetries,
        now,
        now,
        "任务租约已过期，已自动回收",
        "任务租约已过期，已自动回收，准备重试",
        ...staggeredRetryTimes,
        now
      ) as Array<{ id: number }>;
      return rows.map((row) => row.id).sort((a, b) => a - b);
    }
  };
}
