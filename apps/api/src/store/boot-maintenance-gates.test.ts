import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { initSchema } from "./db.js";
import { migrateSnapshotProvenance } from "./snapshot-provenance-migrations.js";

/**
 * 冷启动门禁测试：这些迁移不再每次启动都做全表重算，必须仍然满足
 * 「数据没变就跳过」+「数据变了/派生表被清空就自愈重建」两件事。
 */

const categorySnapshotInsert = `INSERT INTO amazon_bestseller_rank_snapshot
  (category_id, category_name, marketplace, snapshot_date, rank_no, asin, title)
  VALUES (1, 'Ice Makers', 'amazon.com', ?, ?, ?, 'Fixture product')`;

const serpSnapshotInsert = `INSERT INTO amazon_keyword_serp_snapshot
  (keyword_id, keyword, marketplace, snapshot_date, absolute_rank, asin, title, bestseller_ranks_json)
  VALUES (1, 'ice maker', 'amazon.com', ?, 1, ?, 'Fixture product', ?)`;

describe("boot-time derived data gates", () => {
  it("skips the BSR history rebuild until snapshots change and still self-heals after the history table is cleared", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      db.prepare(categorySnapshotInsert).run("2026-12-01", 3, "B0GATE0001");
      db.prepare(serpSnapshotInsert).run("2026-12-01", "B0GATE0002", JSON.stringify([{ rank: 7, category: "Ice Makers" }]));

      const prepare = vi.spyOn(db, "prepare");
      initSchema(db);
      expect(historyBackfillPrepares(prepare)).toBeGreaterThan(0);
      expect(listHistoryAsins(db)).toEqual(["B0GATE0001", "B0GATE0002"]);

      // 快照没变、历史行也没减少 → 整段跳过（不再 prepare 回填语句）。
      prepare.mockClear();
      initSchema(db);
      expect(historyBackfillPrepares(prepare)).toBe(0);

      // 新快照落地 → 指纹变化 → 重新回填。
      db.prepare(categorySnapshotInsert).run("2026-12-02", 4, "B0GATE0003");
      prepare.mockClear();
      initSchema(db);
      expect(historyBackfillPrepares(prepare)).toBeGreaterThan(0);
      expect(listHistoryAsins(db)).toHaveLength(3);

      // 历史表被清空（pipeline.test.ts / category-intelligence.test.ts 依赖的自愈路径）。
      db.exec("DELETE FROM amazon_bsr_rank_history");
      prepare.mockClear();
      initSchema(db);
      expect(historyBackfillPrepares(prepare)).toBeGreaterThan(0);
      expect(listHistoryAsins(db)).toHaveLength(3);
    } finally {
      db.close();
    }
  });

  it("keeps operational indexes and action-insight dedupe one-off once the target shape is already in place", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const exec = vi.spyOn(db, "exec");
      const prepare = vi.spyOn(db, "prepare");

      initSchema(db);
      expect(operationalIndexRebuilds(exec)).toBe(0);
      expect(actionInsightDedupePrepares(prepare)).toBe(0);

      // 退回迁移前的旧形态（不带 org_id，且 createTables 的 IF NOT EXISTS 不会重建它）
      // → 下次启动必须重建。
      db.exec("DROP INDEX idx_alert_date");
      db.exec("CREATE INDEX idx_alert_date ON amazon_alert_log(alert_date)");
      exec.mockClear();
      initSchema(db);
      expect(operationalIndexRebuilds(exec)).toBe(1);
      expect(describeIndex(db, "idx_alert_date")).toEqual(["org_id", "alert_date"]);

      // 去重闸门仍以唯一索引存在性为准：索引在，重复目标行不可能存在。
      prepare.mockClear();
      initSchema(db);
      expect(actionInsightDedupePrepares(prepare)).toBe(0);
    } finally {
      db.close();
    }
  });

  it("normalizes snapshot provenance only while a row still lacks synchronization evidence", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      // 升级后的一次性全量规范化已经由 initSchema 记录过标记；这里模拟采集路径
      // 漏写 last_synced_at 的行，探针必须能重新发现它。
      db.prepare(
        `INSERT INTO amazon_keyword_serp_snapshot
         (keyword_id, keyword, marketplace, snapshot_date, asin, title, created_at)
         VALUES (1, 'ice maker', 'amazon.com', '2026-12-01', 'B0PROV0001', 'Fixture product', '2026-12-01T00:00:00.000Z')`
      ).run();

      const exec = vi.spyOn(db, "exec");
      migrateSnapshotProvenance(db);
      expect(provenanceNormalizations(exec)).toEqual(["amazon_keyword_serp_snapshot"]);
      // 只补空值：last_synced_at 从未同步证据回落到 created_at，非空的
      // data_source / sync_status 保持建表默认值（'manual'）不被改写。
      expect(readProvenance(db, "B0PROV0001")).toEqual({
        data_source: "manual",
        last_synced_at: "2026-12-01T00:00:00.000Z",
        sync_status: "manual"
      });

      exec.mockClear();
      migrateSnapshotProvenance(db);
      expect(provenanceNormalizations(exec)).toEqual([]);
    } finally {
      db.close();
    }
  });
});

function historyBackfillPrepares(prepare: ReturnType<typeof vi.spyOn>): number {
  return prepare.mock.calls.filter(([sql]) => String(sql).includes("INSERT INTO amazon_bsr_rank_history")).length;
}

function actionInsightDedupePrepares(prepare: ReturnType<typeof vi.spyOn>): number {
  return prepare.mock.calls.filter(([sql]) => String(sql).includes("DELETE FROM amazon_competitor_action_insight")).length;
}

function operationalIndexRebuilds(exec: ReturnType<typeof vi.spyOn>): number {
  return exec.mock.calls.filter(([sql]) => String(sql).includes("DROP INDEX IF EXISTS idx_asin_keyword_date")).length;
}

function provenanceNormalizations(exec: ReturnType<typeof vi.spyOn>): string[] {
  return exec.mock.calls
    .map(([sql]) => String(sql))
    .filter((sql) => sql.includes("SET data_source = CASE WHEN"))
    .map((sql) => (/UPDATE (\w+)/.exec(sql)?.[1] ?? "unknown"))
    .sort();
}

function listHistoryAsins(db: DatabaseSync): string[] {
  return (
    db.prepare("SELECT asin FROM amazon_bsr_rank_history ORDER BY asin").all() as Array<{ asin: string }>
  ).map((row) => row.asin);
}

function describeIndex(db: DatabaseSync, name: string): string[] {
  return (db.prepare(`PRAGMA index_info(${name})`).all() as Array<{ name: string | null }>).map((column) => column.name ?? "");
}

function readProvenance(db: DatabaseSync, asin: string) {
  return db.prepare("SELECT data_source, last_synced_at, sync_status FROM amazon_keyword_serp_snapshot WHERE asin = ?").get(asin);
}
