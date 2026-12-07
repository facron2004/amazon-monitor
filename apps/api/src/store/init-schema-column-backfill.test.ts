import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { initSchema } from "./db.js";

/**
 * `initSchema` 的 `ensureColumn` 有一段历史重复：同一批列在 `createTables` 之前
 * （为了 CREATE INDEX 不失败）和之后各写了一遍。第二遍已删除，这里用「迁移前的
 * 旧表形态」验证第一遍仍然覆盖全部列——少一条会在老库上变成运行期错误。
 */
describe("initSchema legacy column backfill", () => {
  function columns(db: DatabaseSync, table: string): string[] {
    return (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .map((column) => column.name);
  }

  it("adds every column the store expects to a pre-migration database", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`
        CREATE TABLE amazon_keyword_monitor (
          id INTEGER PRIMARY KEY AUTOINCREMENT, keyword TEXT NOT NULL, marketplace TEXT NOT NULL,
          status INTEGER NOT NULL DEFAULT 1, created_at TEXT, updated_at TEXT
        );
        CREATE TABLE amazon_collect_job_queue (
          id INTEGER PRIMARY KEY AUTOINCREMENT, task_type TEXT NOT NULL, target_id INTEGER,
          date TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL
        );
        CREATE TABLE amazon_collect_task_log (
          id INTEGER PRIMARY KEY AUTOINCREMENT, task_type TEXT NOT NULL, keyword_id INTEGER,
          keyword TEXT, marketplace TEXT, status TEXT, start_time TEXT, end_time TEXT,
          page_count INTEGER, success_count INTEGER, fail_count INTEGER, error_message TEXT,
          retry_count INTEGER
        );
        CREATE TABLE amazon_detail_retry_state (
          id INTEGER PRIMARY KEY AUTOINCREMENT, asin TEXT NOT NULL, marketplace TEXT NOT NULL,
          retry_count INTEGER NOT NULL DEFAULT 0, next_retry_at TEXT
        );
        CREATE TABLE data_source_sync_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT, org_id INTEGER NOT NULL DEFAULT 1,
          data_source_id INTEGER NOT NULL,
          operation TEXT NOT NULL, status TEXT NOT NULL, total_rows INTEGER DEFAULT 0,
          imported_rows INTEGER DEFAULT 0, failed_rows INTEGER DEFAULT 0,
          created_records INTEGER DEFAULT 0, updated_records INTEGER DEFAULT 0,
          started_at TEXT NOT NULL, finished_at TEXT
        );
      `);

      initSchema(db);

      expect(columns(db, "amazon_keyword_monitor")).toEqual(
        expect.arrayContaining(["priority", "org_id"]),
      );
      expect(columns(db, "amazon_collect_job_queue")).toEqual(
        expect.arrayContaining(["org_id", "force_refresh", "lease_owner", "lease_token", "lease_expires_at", "next_attempt_at"]),
      );
      expect(columns(db, "amazon_collect_task_log")).toEqual(
        expect.arrayContaining([
          "org_id", "list_ms", "detail_ms", "card_count", "detail_count", "critical_page_count",
          "critical_review_count", "helpful_page_count", "helpful_review_count",
          "top_star_page_count", "top_star_review_count",
        ]),
      );
      expect(columns(db, "amazon_detail_retry_state")).toEqual(
        expect.arrayContaining(["recovered_count", "last_recovered_at"]),
      );
      expect(columns(db, "data_source_sync_runs")).toEqual(
        expect.arrayContaining([
          "domain", "trigger", "mode", "idempotency_key", "credential_version", "marketplaces_json",
          "requested_from_date", "requested_to_date", "checkpoint_summary", "external_request_id",
          "retry_count", "error_code",
        ]),
      );
      // 队列的唯一索引仍然存在（重启路径不会把它丢掉）
      const queueIndexes = db.prepare("PRAGMA index_list(amazon_collect_job_queue)").all() as Array<{ name: string }>;
      expect(queueIndexes.map((index) => index.name)).toContain("idx_queue_dedup_active");
    } finally {
      db.close();
    }
  });

  it("is idempotent: a second initSchema adds nothing and keeps every column", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const snapshot = ["amazon_collect_job_queue", "amazon_collect_task_log", "data_source_sync_runs"]
        .map((table) => [table, columns(db, table)]);
      initSchema(db);
      for (const [table, expected] of snapshot) {
        expect(columns(db, table as string)).toEqual(expected as string[]);
      }
    } finally {
      db.close();
    }
  });
});
