import type { StoreDatabase } from "./store-database.js";
import { buildWhere, whereEq } from "./sql-utils.js";
import type { CollectionFreshness, ProductSyncStatus } from "@amazon-monitor/shared";

type TaskType = CollectionFreshness["taskType"] | "competitor_voc";
type JobStatus = CollectionFreshness["lastStatus"];

interface QueueFreshnessRow {
  task_type: TaskType;
  total_jobs: number;
  failed_jobs: number;
  last_completed_at: string | null;
  last_started_at: string | null;
  last_status: JobStatus;
  last_error_message: string | null;
}

interface SnapshotFreshnessRow {
  data_source: string;
  last_synced_at: string | null;
  sync_status: ProductSyncStatus;
}

interface SnapshotCandidateRow extends SnapshotFreshnessRow {
  created_at: string | null;
  id: number;
}

// 快照表只追加不更新（last_synced_at / created_at 在插入时写入），
// 因此 COALESCE(last_synced_at, created_at) 的最大值必然出自两个
// 单列最大值候选之一。按单列 DESC + LIMIT 1 可走索引，避免全表排序。
function snapshotCandidate(
  db: StoreDatabase,
  sql: string,
  scope: number | null
): SnapshotCandidateRow | null {
  const row = db.prepare(sql).get(scope, scope) as SnapshotCandidateRow | undefined;
  return row ?? null;
}

function candidateKey(row: SnapshotCandidateRow): string {
  return row.last_synced_at ?? row.created_at ?? "";
}

function latestSnapshotCandidate(
  bySynced: SnapshotCandidateRow | null,
  byCreated: SnapshotCandidateRow | null
): SnapshotCandidateRow | null {
  if (!bySynced) return byCreated;
  if (!byCreated) return bySynced;
  const syncedKey = candidateKey(bySynced);
  const createdKey = candidateKey(byCreated);
  if (syncedKey > createdKey) return bySynced;
  if (syncedKey < createdKey) return byCreated;
  return bySynced.id >= byCreated.id ? bySynced : byCreated;
}

function latestSnapshotFreshness(
  db: StoreDatabase,
  taskType: TaskType,
  orgId?: number
): SnapshotFreshnessRow | null {
  const scope = orgId ?? null;
  if (taskType === "keyword") {
    const bySynced = snapshotCandidate(db, `
        SELECT snapshot.data_source, snapshot.last_synced_at, snapshot.sync_status, snapshot.created_at, snapshot.id
        FROM amazon_keyword_serp_snapshot snapshot
        WHERE (CAST(? AS TEXT) IS NULL OR snapshot.keyword_id IN (
          SELECT id FROM amazon_keyword_monitor WHERE org_id = ?
        ))
        ORDER BY snapshot.last_synced_at DESC, snapshot.id DESC
        LIMIT 1
      `, scope);
    const byCreated = snapshotCandidate(db, `
        SELECT snapshot.data_source, snapshot.last_synced_at, snapshot.sync_status, snapshot.created_at, snapshot.id
        FROM amazon_keyword_serp_snapshot snapshot
        WHERE (CAST(? AS TEXT) IS NULL OR snapshot.keyword_id IN (
          SELECT id FROM amazon_keyword_monitor WHERE org_id = ?
        ))
        ORDER BY snapshot.created_at DESC, snapshot.id DESC
        LIMIT 1
      `, scope);
    return latestSnapshotCandidate(bySynced, byCreated);
  }
  if (taskType === "review_voc") {
    const row = db.prepare(`
        SELECT 'amazon_playwright' AS data_source, state.last_success_at AS last_synced_at, state.sync_status
        FROM own_product_review_sync state
        JOIN own_products product ON product.id = state.product_id
        WHERE (CAST(? AS TEXT) IS NULL OR product.org_id = ?) AND state.last_success_at IS NOT NULL
        ORDER BY state.last_success_at DESC
        LIMIT 1
      `).get(scope, scope) as SnapshotFreshnessRow | undefined;
    return row ?? null;
  }
  if (taskType === "competitor_voc") {
    const row = db.prepare(`
        SELECT 'amazon_playwright' AS data_source, state.last_success_at AS last_synced_at, state.sync_status
        FROM amazon_competitor_review_sync state
        WHERE (CAST(? AS TEXT) IS NULL OR state.org_id = ?) AND state.last_success_at IS NOT NULL
        ORDER BY state.last_success_at DESC
        LIMIT 1
      `).get(scope, scope) as SnapshotFreshnessRow | undefined;
    return row ?? null;
  }
  const bySynced = snapshotCandidate(db, `
      SELECT snapshot.data_source, snapshot.last_synced_at, snapshot.sync_status, snapshot.created_at, snapshot.id
      FROM amazon_bestseller_rank_snapshot snapshot
      WHERE (CAST(? AS TEXT) IS NULL OR snapshot.category_id IN (
        SELECT id FROM amazon_bestseller_category_monitor WHERE org_id = ?
      ))
      ORDER BY snapshot.last_synced_at DESC, snapshot.id DESC
      LIMIT 1
    `, scope);
  const byCreated = snapshotCandidate(db, `
      SELECT snapshot.data_source, snapshot.last_synced_at, snapshot.sync_status, snapshot.created_at, snapshot.id
      FROM amazon_bestseller_rank_snapshot snapshot
      WHERE (CAST(? AS TEXT) IS NULL OR snapshot.category_id IN (
        SELECT id FROM amazon_bestseller_category_monitor WHERE org_id = ?
      ))
      ORDER BY snapshot.created_at DESC, snapshot.id DESC
      LIMIT 1
    `, scope);
  return latestSnapshotCandidate(bySynced, byCreated);
}

function resolveSyncStatus(
  jobStatus: JobStatus,
  snapshotStatus: ProductSyncStatus | null
): ProductSyncStatus | null {
  if (jobStatus === "failed") return "failed";
  if (jobStatus === "pending" || jobStatus === "processing") return "pending";
  if (snapshotStatus) return snapshotStatus;
  return jobStatus === "completed" ? "success" : null;
}

export function getCollectionFreshness(
  db: StoreDatabase,
  orgId?: number
): CollectionFreshness[] {
  const allTaskTypes = ["category", "competitor_voc", "keyword", "review_voc"] as const;
  const where = buildWhere({ clause: "q.task_type = ?" }, whereEq("q.org_id", orgId));
  // Materialize each single-row aggregate so PostgreSQL can plan each type
  // independently without scheduling parallel workers for the union.
  const byTypeSql = `
    SELECT ? AS task_type, COUNT(*) AS total_jobs,
      SUM(CASE WHEN q.status = 'failed' THEN 1 ELSE 0 END) AS failed_jobs,
      MAX(q.completed_at) AS last_completed_at,
      MAX(q.started_at) AS last_started_at,
      MAX(q.id) AS latest_id
    FROM amazon_collect_job_queue q
    ${where.sql}
    HAVING COUNT(*) > 0
  `;
  const rows = db.prepare(`
    WITH category AS MATERIALIZED (${byTypeSql}),
      competitor_voc AS MATERIALIZED (${byTypeSql}),
      keyword AS MATERIALIZED (${byTypeSql}),
      review_voc AS MATERIALIZED (${byTypeSql}),
      by_type AS (
        SELECT * FROM category
        UNION ALL SELECT * FROM competitor_voc
        UNION ALL SELECT * FROM keyword
        UNION ALL SELECT * FROM review_voc
      )
    SELECT by_type.task_type, by_type.total_jobs, by_type.failed_jobs,
      by_type.last_completed_at, by_type.last_started_at,
      latest.status AS last_status, latest.error_message AS last_error_message
    FROM by_type
    JOIN amazon_collect_job_queue latest ON latest.id = by_type.latest_id
  `).all(...allTaskTypes.flatMap((taskType) => [taskType, taskType, ...where.params])) as unknown as QueueFreshnessRow[];
  const queueByType = new Map(rows.map((row) => [row.task_type, row]));
  const configured = db.prepare(`
    SELECT
      (SELECT COUNT(*) FROM amazon_keyword_monitor
        WHERE (CAST(? AS TEXT) IS NULL OR org_id = ?)) AS keyword_count,
      (SELECT COUNT(*) FROM amazon_bestseller_category_monitor
        WHERE (CAST(? AS TEXT) IS NULL OR org_id = ?)) AS category_count,
      (SELECT COUNT(*) FROM own_products
        WHERE status = 'active' AND asin IS NOT NULL AND TRIM(asin) <> ''
          AND (CAST(? AS TEXT) IS NULL OR org_id = ?)) AS review_voc_count,
      (SELECT COUNT(*) FROM amazon_competitor_pool
        WHERE status = 1 AND asin IS NOT NULL AND TRIM(asin) <> ''
          AND (CAST(? AS TEXT) IS NULL OR org_id = ?)) AS competitor_voc_count
  `).get(
    orgId ?? null, orgId ?? null,
    orgId ?? null, orgId ?? null,
    orgId ?? null, orgId ?? null,
    orgId ?? null, orgId ?? null
  ) as {
    keyword_count: number;
    category_count: number;
    review_voc_count: number;
    competitor_voc_count: number;
  };

  const competitorSnapshot = latestSnapshotFreshness(db, "competitor_voc", orgId);
  const includeCompetitorVoc =
    Number(configured.competitor_voc_count) > 0 ||
    queueByType.has("competitor_voc") ||
    competitorSnapshot !== null;
  const taskTypes = includeCompetitorVoc
    ? allTaskTypes
    : (["category", "keyword", "review_voc"] as const);

  return taskTypes.map((taskType) => {
    const queue = queueByType.get(taskType);
    const snapshot = taskType === "competitor_voc"
      ? competitorSnapshot
      : latestSnapshotFreshness(db, taskType, orgId);
    const lastStatus = queue?.last_status ?? null;
    const syncStatus = resolveSyncStatus(lastStatus, snapshot?.sync_status ?? null);
    return {
      taskType: taskType as CollectionFreshness["taskType"],
      lastCompletedAt: queue?.last_completed_at ?? null,
      lastStartedAt: queue?.last_started_at ?? null,
      lastStatus,
      dataSource: snapshot?.data_source ?? (queue ? "amazon_playwright" : null),
      lastSyncedAt: snapshot?.last_synced_at ?? queue?.last_completed_at ?? null,
      syncStatus,
      syncError: syncStatus === "failed" ? queue?.last_error_message ?? "采集失败" : null,
      configured: Number(configured[`${taskType}_count`]) > 0,
      totalJobs: queue?.total_jobs ?? 0,
      failedJobs: queue?.failed_jobs ?? 0
    };
  });
}
