import type { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../sql-utils.js";

export const queueClaimOrderIndexSql = `CREATE INDEX IF NOT EXISTS idx_queue_pending_claim_order
  ON amazon_collect_job_queue(COALESCE(next_attempt_at, created_at), id)
  WHERE status = 'pending';`;

/**
 * `amazon_collect_job_queue` 表 + 常规索引。
 *
 * 唯一索引 `idx_queue_dedup_active` 不在这里：它依赖「先全表去重、再建唯一索引」
 * 的两步流程，且只在索引形态不对时才需要重跑，所以由 `ensureQueueDedupIndex`
 * 负责（见下）。
 */
export const queueSchemaSql = `
CREATE TABLE IF NOT EXISTS amazon_collect_job_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id INTEGER NOT NULL DEFAULT 1,
  task_type TEXT NOT NULL,
  target_id INTEGER,
  date TEXT NOT NULL,
  force_refresh INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  started_at TEXT,
  completed_at TEXT,
  error_message TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT,
  lease_owner TEXT,
  lease_token TEXT,
  lease_expires_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_queue_status_id ON amazon_collect_job_queue(status, id ASC);
CREATE INDEX IF NOT EXISTS idx_queue_pending_next_attempt ON amazon_collect_job_queue(status, next_attempt_at, id ASC);
${queueClaimOrderIndexSql}
CREATE INDEX IF NOT EXISTS idx_queue_pending_age ON amazon_collect_job_queue(status, created_at);
CREATE INDEX IF NOT EXISTS idx_queue_org_status_id ON amazon_collect_job_queue(org_id, status, id DESC);
-- getCollectionFreshness 的相关子查询按 (task_type, org_id) 找最新一行：
-- org_id 为 NULL 时退化为 (task_type, id DESC) 扫描，org_id 非空时走本索引前缀。
CREATE INDEX IF NOT EXISTS idx_queue_task_org_id ON amazon_collect_job_queue(task_type, org_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_queue_terminal_task_id ON amazon_collect_job_queue(status, task_type, id DESC);
-- freshness 的 total_jobs / failed_jobs 按 task_type 聚合：覆盖索引避免回表。
CREATE INDEX IF NOT EXISTS idx_queue_task_status ON amazon_collect_job_queue(task_type, status);
CREATE INDEX IF NOT EXISTS idx_queue_processing_lease ON amazon_collect_job_queue(status, lease_expires_at, id ASC);
CREATE INDEX IF NOT EXISTS idx_queue_dedup ON amazon_collect_job_queue(org_id, task_type, target_id, date, status);
`;

export const queueDedupIndexName = "idx_queue_dedup_active";

/** HTTP 活跃任务去重的唯一索引形态：列顺序 + 部分索引谓词。 */
const queueDedupIndexColumns = ["org_id", "task_type", "target_id", "date", "force_refresh"] as const;
const queueDedupIndexPredicate = "status IN ('pending', 'processing')";

const queueDedupeSql = `
DELETE FROM amazon_collect_job_queue
WHERE id NOT IN (
  SELECT MIN(id) FROM amazon_collect_job_queue
  WHERE status IN ('pending', 'processing')
  GROUP BY org_id, task_type, target_id, date, force_refresh
) AND status IN ('pending', 'processing');`;

const queueDedupIndexSql = `CREATE UNIQUE INDEX IF NOT EXISTS ${queueDedupIndexName}
  ON amazon_collect_job_queue(org_id, task_type, target_id, date, force_refresh)
  WHERE ${queueDedupIndexPredicate};`;

/**
 * 保证队列活跃任务唯一索引存在且形态正确。
 *
 * 老实现是「每次启动先 DROP INDEX、再全表去重 DELETE、再 CREATE UNIQUE INDEX」。
 * 队列表是运行时热点（freshness / queue stats 都读它），而重建只在索引形态变更
 * 时才需要，所以这里先比对现有形态（列顺序 + 部分索引谓词），达标就直接返回。
 *
 * 判据成本：`sqlite_master` + `PRAGMA index_list` + `PRAGMA index_info` ≈ 0.02ms；
 * 重建成本：一次全表扫描 + 一次索引构建。返回 true 表示这次真的重建了。
 */
export function ensureQueueDedupIndex(db: DatabaseSync): boolean {
  if (queueDedupIndexIsCurrent(db)) {
    return false;
  }
  withTransaction(db, () => {
    db.exec(`DROP INDEX IF EXISTS ${queueDedupIndexName};`);
    db.exec(queueDedupeSql);
    db.exec(queueDedupIndexSql);
  });
  return true;
}

function queueDedupIndexIsCurrent(db: DatabaseSync): boolean {
  const indexes = db.prepare("PRAGMA index_list(amazon_collect_job_queue)").all() as Array<{
    name: string;
    unique: number;
    partial?: number;
  }>;
  const index = indexes.find((item) => item.name === queueDedupIndexName);
  if (!index || index.unique !== 1 || index.partial !== 1) {
    return false;
  }
  const columns = db.prepare(`PRAGMA index_info(${queueDedupIndexName})`).all() as Array<{ name: string | null }>;
  if (columns.map((column) => column.name).join(",") !== queueDedupIndexColumns.join(",")) {
    return false;
  }
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(queueDedupIndexName) as { sql: string | null } | undefined;
  return normalizePartialIndexPredicate(row?.sql ?? "") === normalizePartialIndexPredicate(queueDedupIndexPredicate);
}

/** `PRAGMA index_info` 不含 WHERE 谓词，只能从 sqlite_master 的 DDL 文本里取。 */
function normalizePartialIndexPredicate(sql: string): string {
  const whereAt = sql.search(/\bWHERE\b/i);
  const predicate = whereAt < 0 ? sql : sql.slice(whereAt + "WHERE".length);
  return predicate
    .replace(/["`[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
