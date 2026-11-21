import type { DatabaseSync } from "node:sqlite";

/**
 * 运行时数据修剪。
 *
 * `amazon_collect_job_queue` 的终态行（completed/failed）、
 * `amazon_collect_task_log` 任务日志和 `amazon_worker_heartbeat` 心跳
 * 都只增不减。队列表尤其是热点：每次切菜单前端都会请求 freshness +
 * queue-stats，对同一张表做全表聚合——表越大，API 事件循环被同步查询
 * 占住的时间越长，前端表现就是"一切换菜单服务就不稳定"。
 *
 * 修剪策略：
 * - 队列终态行：每个 (task_type) 只保留最近 N 条，且终态行总数超过上限时裁剪。
 *   pending/processing 行永不删除（它们是活跃工作状态）。
 * - 任务日志：保留最近 N 条。
 * - Worker 心跳：每个 worker_id 一行（upsert），只清理久未上报的僵尸行。
 *
 * 调用时机：API 启动时一次 + 每 10 分钟一次。DELETE 走索引、单语句，
 * 在 WAL 模式下开销极低。
 */

const QUEUE_TERMINAL_RETAIN_PER_TYPE = 500;
const QUEUE_TERMINAL_MAX_TOTAL = 5000;
const TASK_LOG_RETAIN = 2000;
const HEARTBEAT_STALE_MS = 7 * 24 * 60 * 60 * 1000;

export interface PruneResult {
  queueTerminalDeleted: number;
  taskLogDeleted: number;
  heartbeatDeleted: number;
}

function pruneQueueTerminalRows(db: DatabaseSync): number {
  // 按每个 task_type 保留最近 N 条终态行；超过总上限时再做一次全局裁剪。
  const perType = db.prepare(`
    DELETE FROM amazon_collect_job_queue
    WHERE status IN ('completed', 'failed')
      AND id NOT IN (
        SELECT id FROM (
          SELECT id, ROW_NUMBER() OVER (
            PARTITION BY task_type ORDER BY id DESC
          ) AS rn
          FROM amazon_collect_job_queue
          WHERE status IN ('completed', 'failed')
        ) WHERE rn <= ?
      )
  `).run(QUEUE_TERMINAL_RETAIN_PER_TYPE);
  let deleted = Number(perType.changes);

  const total = db.prepare(`
    SELECT COUNT(*) AS total FROM amazon_collect_job_queue WHERE status IN ('completed', 'failed')
  `).get() as { total: number };
  if (total.total > QUEUE_TERMINAL_MAX_TOTAL) {
    const trim = db.prepare(`
      DELETE FROM amazon_collect_job_queue
      WHERE status IN ('completed', 'failed')
        AND id NOT IN (
          SELECT id FROM amazon_collect_job_queue
          WHERE status IN ('completed', 'failed')
          ORDER BY id DESC LIMIT ?
        )
    `).run(QUEUE_TERMINAL_MAX_TOTAL);
    deleted += Number(trim.changes);
  }
  return deleted;
}

function pruneTaskLogs(db: DatabaseSync): number {
  const result = db.prepare(`
    DELETE FROM amazon_collect_task_log
    WHERE id NOT IN (
      SELECT id FROM amazon_collect_task_log ORDER BY id DESC LIMIT ?
    )
  `).run(TASK_LOG_RETAIN);
  return Number(result.changes);
}

function pruneWorkerHeartbeats(db: DatabaseSync): number {
  const cutoff = new Date(Date.now() - HEARTBEAT_STALE_MS).toISOString();
  const result = db.prepare(`
    DELETE FROM amazon_worker_heartbeat WHERE last_beat_at < ?
  `).run(cutoff);
  return Number(result.changes);
}

export function pruneRuntimeTables(db: DatabaseSync): PruneResult {
  return {
    queueTerminalDeleted: pruneQueueTerminalRows(db),
    taskLogDeleted: pruneTaskLogs(db),
    heartbeatDeleted: pruneWorkerHeartbeats(db)
  };
}

const PRUNE_INTERVAL_MS = 10 * 60 * 1000;

/**
 * 启动时立即修剪一次，之后每 10 分钟循环。返回停止函数（测试/关停用）。
 */
export function startRuntimePruner(db: DatabaseSync, log?: (message: string) => void): () => void {
  const runOnce = () => {
    try {
      const result = pruneRuntimeTables(db);
      if (result.queueTerminalDeleted + result.taskLogDeleted + result.heartbeatDeleted > 0 && log) {
        log(`[maintenance] pruned runtime tables: queue=${result.queueTerminalDeleted}, taskLog=${result.taskLogDeleted}, heartbeat=${result.heartbeatDeleted}`);
      }
    } catch (error) {
      console.error("[maintenance] runtime prune failed:", error);
    }
  };
  runOnce();
  const timer = setInterval(runOnce, PRUNE_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}
