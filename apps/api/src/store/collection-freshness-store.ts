import type { DatabaseSync } from "node:sqlite";
import type { CollectionFreshness, ProductSyncStatus } from "@amazon-monitor/shared";

type TaskType = CollectionFreshness["taskType"];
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
  db: DatabaseSync,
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
  db: DatabaseSync,
  taskType: TaskType,
  orgId?: number
): SnapshotFreshnessRow | null {
  const scope = orgId ?? null;
  if (taskType === "keyword") {
    const bySynced = snapshotCandidate(db, `
        SELECT snapshot.data_source, snapshot.last_synced_at, snapshot.sync_status, snapshot.created_at, snapshot.id
        FROM amazon_keyword_serp_snapshot snapshot
        WHERE (? IS NULL OR snapshot.keyword_id IN (
          SELECT id FROM amazon_keyword_monitor WHERE org_id = ?
        ))
        ORDER BY snapshot.last_synced_at DESC, snapshot.id DESC
        LIMIT 1
      `, scope);
    const byCreated = snapshotCandidate(db, `
        SELECT snapshot.data_source, snapshot.last_synced_at, snapshot.sync_status, snapshot.created_at, snapshot.id
        FROM amazon_keyword_serp_snapshot snapshot
        WHERE (? IS NULL OR snapshot.keyword_id IN (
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
        WHERE (? IS NULL OR product.org_id = ?) AND state.last_success_at IS NOT NULL
        ORDER BY state.last_success_at DESC
        LIMIT 1
      `).get(scope, scope) as SnapshotFreshnessRow | undefined;
    return row ?? null;
  }
  const bySynced = snapshotCandidate(db, `
      SELECT snapshot.data_source, snapshot.last_synced_at, snapshot.sync_status, snapshot.created_at, snapshot.id
      FROM amazon_bestseller_rank_snapshot snapshot
      WHERE (? IS NULL OR snapshot.category_id IN (
        SELECT id FROM amazon_bestseller_category_monitor WHERE org_id = ?
      ))
      ORDER BY snapshot.last_synced_at DESC, snapshot.id DESC
      LIMIT 1
    `, scope);
  const byCreated = snapshotCandidate(db, `
      SELECT snapshot.data_source, snapshot.last_synced_at, snapshot.sync_status, snapshot.created_at, snapshot.id
      FROM amazon_bestseller_rank_snapshot snapshot
      WHERE (? IS NULL OR snapshot.category_id IN (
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
  db: DatabaseSync,
  orgId?: number
): CollectionFreshness[] {
  const scope = orgId ?? null;
  // 每个聚合单独按 (task_type, org_id, id DESC) / (task_type, status) 索引取数，
  // 避免原「GROUP BY 全表 + 每行 2 个相关子查询」对大表的全扫。
  // 队列表由 runtime-pruner 修剪终态行，这里只需扫每个 task_type 的少量行。
  const taskTypes = ["category", "keyword", "review_voc"] as const;
  const queueByType = new Map<TaskType, QueueFreshnessRow>();
  for (const taskType of taskTypes) {
    const agg = db.prepare(`
      SELECT COUNT(*) AS total_jobs,
        SUM(CASE WHEN q.status = 'failed' THEN 1 ELSE 0 END) AS failed_jobs,
        MAX(q.completed_at) AS last_completed_at,
        MAX(q.started_at) AS last_started_at
      FROM amazon_collect_job_queue q
      WHERE q.task_type = ? AND (? IS NULL OR q.org_id = ?)
    `).get(taskType, scope, scope) as
      | { total_jobs: number; failed_jobs: number | null; last_completed_at: string | null; last_started_at: string | null }
      | undefined;
    const last = db.prepare(`
      SELECT status AS last_status, error_message AS last_error_message
      FROM amazon_collect_job_queue q2
      WHERE q2.task_type = ? AND (? IS NULL OR q2.org_id = ?)
      ORDER BY q2.id DESC LIMIT 1
    `).get(taskType, scope, scope) as
      | { last_status: JobStatus; last_error_message: string | null }
      | undefined;
    // COUNT(*) 聚合即使无行也恒返回一行（total_jobs=0），必须按 total_jobs
    // 判断是否真的有任务；否则空队列也会生成 lastStatus='pending' 的伪条目，
    // 顶栏会误报"采集中"。
    if (agg && agg.total_jobs > 0) {
      queueByType.set(taskType, {
        task_type: taskType,
        total_jobs: agg.total_jobs,
        failed_jobs: agg.failed_jobs ?? 0,
        last_completed_at: agg.last_completed_at,
        last_started_at: agg.last_started_at,
        last_status: last?.last_status ?? "pending",
        last_error_message: last?.last_error_message ?? null
      });
    }
  }

  return taskTypes.map((taskType) => {
    const queue = queueByType.get(taskType);
    const snapshot = latestSnapshotFreshness(db, taskType, orgId);
    const lastStatus = queue?.last_status ?? null;
    const syncStatus = resolveSyncStatus(lastStatus, snapshot?.sync_status ?? null);
    return {
      taskType,
      lastCompletedAt: queue?.last_completed_at ?? null,
      lastStartedAt: queue?.last_started_at ?? null,
      lastStatus,
      dataSource: snapshot?.data_source ?? (queue ? "amazon_playwright" : null),
      lastSyncedAt: snapshot?.last_synced_at ?? queue?.last_completed_at ?? null,
      syncStatus,
      syncError: syncStatus === "failed" ? queue?.last_error_message ?? "采集失败" : null,
      totalJobs: queue?.total_jobs ?? 0,
      failedJobs: queue?.failed_jobs ?? 0
    };
  });
}
