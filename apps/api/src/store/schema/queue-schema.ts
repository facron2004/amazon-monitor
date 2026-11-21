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
DELETE FROM amazon_collect_job_queue
WHERE id NOT IN (
  SELECT MIN(id) FROM amazon_collect_job_queue
  WHERE status IN ('pending', 'processing')
  GROUP BY org_id, task_type, target_id, date, force_refresh
) AND status IN ('pending', 'processing');
CREATE UNIQUE INDEX IF NOT EXISTS idx_queue_dedup_active ON amazon_collect_job_queue(org_id, task_type, target_id, date, force_refresh) WHERE status IN ('pending', 'processing');
`;
