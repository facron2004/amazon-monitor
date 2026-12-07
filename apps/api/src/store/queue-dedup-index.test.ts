import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initSchema } from "../store.js";
import { ensureQueueDedupIndex, queueDedupIndexName } from "./schema/queue-schema.js";

/**
 * 队列唯一索引的启动开销（P2）。
 *
 * 老实现每次 `initSchema` 都：DROP INDEX → 全表去重 DELETE → CREATE UNIQUE INDEX。
 * 队列表是运行时热点，而重建只在索引形态变更时才需要；现在先比对形态
 * （列顺序 + 部分索引谓词），达标就跳过。
 */
describe("ensureQueueDedupIndex", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  interface IndexShape {
    unique: number;
    partial: number;
    columns: Array<string | null>;
    predicate: string;
  }

  function readIndexShape(): IndexShape | null {
    const indexes = db.prepare("PRAGMA index_list(amazon_collect_job_queue)").all() as Array<{
      name: string;
      unique: number;
      partial: number;
    }>;
    const index = indexes.find((item) => item.name === queueDedupIndexName);
    if (!index) return null;
    const columns = db
      .prepare(`PRAGMA index_info(${queueDedupIndexName})`)
      .all() as Array<{ name: string | null }>;
    const row = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
      .get(queueDedupIndexName) as { sql: string | null } | undefined;
    const sql = (row?.sql ?? "").replace(/\s+/g, " ");
    const whereAt = sql.search(/\bWHERE\b/i);
    return {
      unique: index.unique,
      partial: index.partial,
      columns: columns.map((column) => column.name),
      predicate: whereAt < 0 ? "" : sql.slice(whereAt).toUpperCase(),
    };
  }

  function expectedShape() {
    return {
      unique: 1,
      partial: 1,
      columns: ["org_id", "task_type", "target_id", "date", "force_refresh"],
      predicate: "WHERE STATUS IN ('PENDING', 'PROCESSING')",
    };
  }

  it("creates the dedup index during initSchema", () => {
    expect(readIndexShape()).toEqual(expectedShape());
    // 形态已达标 → 第二次判定是「不需要重建」
    expect(ensureQueueDedupIndex(db)).toBe(false);
  });

  it("skips the rebuild on the startup path once the index shape is current", () => {
    const exec = vi.spyOn(db, "exec");
    initSchema(db);
    const statements = exec.mock.calls.map(([sql]) => sql).join("\n");
    expect(statements).not.toContain("DELETE FROM amazon_collect_job_queue");
    expect(statements.toUpperCase()).not.toContain("DROP INDEX IF EXISTS IDX_QUEUE_DEDUP_ACTIVE");
    expect(readIndexShape()).toEqual(expectedShape());
  });

  it("rebuilds the index when the column order is wrong", () => {
    db.exec(`DROP INDEX ${queueDedupIndexName}`);
    db.exec(`CREATE UNIQUE INDEX ${queueDedupIndexName}
      ON amazon_collect_job_queue(task_type, org_id, target_id, date, force_refresh)
      WHERE status IN ('pending', 'processing')`);
    expect(readIndexShape()?.columns).not.toEqual(expectedShape().columns);

    expect(ensureQueueDedupIndex(db)).toBe(true);
    expect(readIndexShape()).toEqual(expectedShape());
  });

  it("rebuilds the index when the partial-index predicate drifted", () => {
    db.exec(`DROP INDEX ${queueDedupIndexName}`);
    db.exec(`CREATE UNIQUE INDEX ${queueDedupIndexName}
      ON amazon_collect_job_queue(org_id, task_type, target_id, date, force_refresh)
      WHERE status = 'pending'`);

    expect(ensureQueueDedupIndex(db)).toBe(true);
    expect(readIndexShape()).toEqual(expectedShape());
  });

  it("rebuilds as a unique index when an equivalent non-unique index exists", () => {
    db.exec(`DROP INDEX ${queueDedupIndexName}`);
    db.exec(`CREATE INDEX ${queueDedupIndexName}
      ON amazon_collect_job_queue(org_id, task_type, target_id, date, force_refresh)
      WHERE status IN ('pending', 'processing')`);

    expect(ensureQueueDedupIndex(db)).toBe(true);
    expect(readIndexShape()).toEqual(expectedShape());
  });

  it("dedupes legacy active rows before recreating the unique index", () => {
    db.exec(`DROP INDEX ${queueDedupIndexName}`);
    const insert = db.prepare(`INSERT INTO amazon_collect_job_queue
      (org_id, task_type, target_id, date, force_refresh, status, created_at)
      VALUES (1, 'keyword', 7, '2026-06-11', 0, 'pending', '2026-06-11T00:00:00.000Z')`);
    insert.run();
    insert.run();
    insert.run();
    // 终态行不受去重影响
    db.prepare(`INSERT INTO amazon_collect_job_queue
      (org_id, task_type, target_id, date, force_refresh, status, created_at)
      VALUES (1, 'keyword', 7, '2026-06-11', 0, 'completed', '2026-06-11T00:00:00.000Z')`).run();
    expect(countQueueRows()).toBe(4);

    expect(ensureQueueDedupIndex(db)).toBe(true);
    expect(countQueueRows()).toBe(2);
    expect(readIndexShape()).toEqual(expectedShape());
    // 唯一索引真的生效了
    expect(() => insert.run()).toThrow(/UNIQUE constraint failed/i);
  });

  function countQueueRows(): number {
    const row = db.prepare("SELECT COUNT(*) AS total FROM amazon_collect_job_queue").get() as { total: number };
    return row.total;
  }
});
