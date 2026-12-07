import type { StoreDatabase } from "./store-database.js";
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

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
 * - 采集失败截图：data/collector-screenshots 下的 PNG 以采集日期开头
 *   （YYYY-MM-DD-<target>-<reason>.png），超过保留天数的删除。失败截图
 *   只服务于近期的排查；错误消息里引用的是本地路径，长期留档无意义且
 *   会随失败次数线性膨胀磁盘。
 *
 * 调用时机：API 启动时一次 + 每 10 分钟一次。DELETE 走索引、单语句，
 * 在 WAL 模式下开销极低。
 */

const QUEUE_TERMINAL_RETAIN_PER_TYPE = 500;
const QUEUE_TERMINAL_MAX_TOTAL = 5000;
const TASK_LOG_RETAIN = 2000;
const HEARTBEAT_STALE_MS = 7 * 24 * 60 * 60 * 1000;
const SCREENSHOT_RETAIN_DAYS = 14;
const SCREENSHOT_DIR = join(process.cwd(), "data", "collector-screenshots");

export interface PruneResult {
  queueTerminalDeleted: number;
  taskLogDeleted: number;
  heartbeatDeleted: number;
  screenshotDeleted: number;
}

function pruneQueueTerminalRows(db: StoreDatabase): number {
  // 按每个 task_type 保留最近 N 条终态行；超过总上限时再做一次全局裁剪。
  // `NOT EXISTS` 而不是 `id NOT IN (SELECT ...)`：后者在子查询列可空时会静默地
  // 「一行都不删」（三值逻辑），而且两个引擎都无法把它规划成 anti-join。
  const perType = db.prepare(`
    DELETE FROM amazon_collect_job_queue
    WHERE status IN ('completed', 'failed')
      AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT id FROM (
            SELECT id, ROW_NUMBER() OVER (
              PARTITION BY task_type ORDER BY id DESC
            ) AS rn
            FROM amazon_collect_job_queue
            WHERE status IN ('completed', 'failed')
          ) ranked WHERE ranked.rn <= ?
        ) keep WHERE keep.id = amazon_collect_job_queue.id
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
        AND NOT EXISTS (
          SELECT 1 FROM (
            SELECT id FROM amazon_collect_job_queue
            WHERE status IN ('completed', 'failed')
            ORDER BY id DESC LIMIT ?
          ) keep WHERE keep.id = amazon_collect_job_queue.id
        )
    `).run(QUEUE_TERMINAL_MAX_TOTAL);
    deleted += Number(trim.changes);
  }
  return deleted;
}

function pruneTaskLogs(db: StoreDatabase): number {
  const result = db.prepare(`
    DELETE FROM amazon_collect_task_log
    WHERE NOT EXISTS (
      SELECT 1 FROM (
        SELECT id FROM amazon_collect_task_log ORDER BY id DESC LIMIT ?
      ) keep WHERE keep.id = amazon_collect_task_log.id
    )
  `).run(TASK_LOG_RETAIN);
  return Number(result.changes);
}

function pruneWorkerHeartbeats(db: StoreDatabase): number {
  const cutoff = new Date(Date.now() - HEARTBEAT_STALE_MS).toISOString();
  const result = db.prepare(`
    DELETE FROM amazon_worker_heartbeat WHERE last_beat_at < ?
  `).run(cutoff);
  return Number(result.changes);
}

function pruneCollectorScreenshots(directory: string = SCREENSHOT_DIR): number {
  // Screenshot filenames start with the collection date (YYYY-MM-DD-...).
  // Stat-based mtime is the fallback for anything not matching the pattern.
  const cutoff = Date.now() - SCREENSHOT_RETAIN_DAYS * 24 * 60 * 60 * 1000;
  let deleted = 0;
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch {
    return 0; // directory absent: nothing collected yet
  }
  for (const name of entries) {
    if (!name.endsWith(".png")) continue;
    let stale: boolean;
    const dateMatch = name.match(/^(\d{4}-\d{2}-\d{2})-/);
    if (dateMatch) {
      const fileDate = new Date(`${dateMatch[1]}T23:59:59.999Z`).getTime();
      stale = Number.isFinite(fileDate) && fileDate < cutoff;
    } else {
      try {
        stale = statSync(join(directory, name)).mtimeMs < cutoff;
      } catch {
        continue;
      }
    }
    if (!stale) continue;
    try {
      unlinkSync(join(directory, name));
      deleted += 1;
    } catch {
      // file may already be gone; ignore
    }
  }
  return deleted;
}

export function pruneRuntimeTables(db: StoreDatabase, options: { screenshotDir?: string } = {}): PruneResult {
  return {
    queueTerminalDeleted: pruneQueueTerminalRows(db),
    taskLogDeleted: pruneTaskLogs(db),
    heartbeatDeleted: pruneWorkerHeartbeats(db),
    screenshotDeleted: pruneCollectorScreenshots(options.screenshotDir)
  };
}

const PRUNE_INTERVAL_MS = 10 * 60 * 1000;

/**
 * 启动时立即修剪一次，之后每 10 分钟循环。返回停止函数（测试/关停用）。
 */
export function startRuntimePruner(db: StoreDatabase, log?: (message: string) => void): () => void {
  const runOnce = () => {
    try {
      const result = pruneRuntimeTables(db);
      if (result.queueTerminalDeleted + result.taskLogDeleted + result.heartbeatDeleted + result.screenshotDeleted > 0 && log) {
        log(`[maintenance] pruned runtime tables: queue=${result.queueTerminalDeleted}, taskLog=${result.taskLogDeleted}, heartbeat=${result.heartbeatDeleted}, screenshot=${result.screenshotDeleted}`);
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
