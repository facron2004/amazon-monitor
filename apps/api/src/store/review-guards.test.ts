import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { sanitizeBestsellerSnapshotRows } from "./review-guards.js";
import { categorySchemaSql } from "./schema/category-schema.js";
import type { BestsellerSnapshotRow } from "./snapshot-mappers.js";

describe("sanitizeBestsellerSnapshotRows", () => {
  it.each(["bounded", "wide"])("checks nearest non-null reviews on either side and between requested dates for %s reads", (size) => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(categorySchemaSql);
      const insert = db.prepare(`
        INSERT INTO amazon_bestseller_rank_snapshot
          (category_id, asin, snapshot_date, review_count, category_name, marketplace, rank_no, title)
        VALUES (?, ?, ?, ?, 'Ice Makers', 'amazon.com', 1, 'Ice Maker')`);
      insert.run(1, "EARLIER", "2026-11-01", 12000);
      insert.run(1, "EARLIER", "2026-11-02", null);
      insert.run(1, "EARLIER", "2026-11-03", 22);
      insert.run(1, "LATER", "2026-11-03", 25);
      insert.run(1, "LATER", "2026-11-04", null);
      insert.run(1, "LATER", "2026-11-10", 12500);
      insert.run(2, "LATER", "2026-11-03", 25);
      insert.run(1, "BETWEEN", "2026-11-03", 50);
      insert.run(1, "BETWEEN", "2026-11-05", 10000);
      insert.run(1, "BETWEEN", "2026-11-07", 55);
      if (size === "wide") addWideHistoryRows(db);

      const rows = db.prepare(`SELECT * FROM amazon_bestseller_rank_snapshot
        WHERE snapshot_date IN (?, ?, ?) ORDER BY id`
      ).all("2026-11-03", "2026-11-04", "2026-11-07") as unknown as BestsellerSnapshotRow[];

      const checked = sanitizeBestsellerSnapshotRows(db, rows);

      expect(checked.slice(0, 6).map((row) => row.review_count)).toEqual([null, null, null, 25, null, null]);
      expect(checked.slice(6)).toEqual(rows.slice(6));
      expect(checked[2]).toBe(rows[2]);
      expect(checked[3]).toBe(rows[3]);
    } finally {
      db.close();
    }
  });

  it.each(["bounded", "wide"])("limits the legacy window to pairs that share a date for %s reads", (size) => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(categorySchemaSql);
      const insert = db.prepare(`
        INSERT INTO amazon_bestseller_rank_snapshot
          (category_id, asin, snapshot_date, review_count, category_name, marketplace, rank_no, title)
        VALUES (?, 'LEGACY', ?, ?, 'Ice Makers', ?, 1, 'Ice Maker')`);
      insert.run(1, "2026-11-01", 12000, "amazon.com");
      insert.run(1, "2026-11-03", 22, "amazon.com");
      insert.run(1, "2026-11-03", 22, "amazon.co.uk");
      insert.run(2, "2026-11-03", 250, "amazon.com");
      if (size === "wide") addWideHistoryRows(db);
      const rows = db.prepare("SELECT * FROM amazon_bestseller_rank_snapshot WHERE snapshot_date = ? ORDER BY id")
        .all("2026-11-03") as unknown as BestsellerSnapshotRow[];

      const prepare = vi.spyOn(db, "prepare");
      expect(sanitizeBestsellerSnapshotRows(db, rows)).toEqual(rows);
      const windows = prepare.mock.calls.filter(([sql]) => sql.includes("LAG(s.review_count)"));
      expect(windows).toHaveLength(1);
      expect(windows[0][0].match(/\?/g)).toHaveLength(2);
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${windows[0][0]}`).all(1, "LEGACY");
      expect(plan.some((step) => String(step.detail).includes("idx_bestseller_review_history"))).toBe(false);
    } finally {
      db.close();
    }
  });
});

function addWideHistoryRows(db: DatabaseSync): void {
  db.prepare(`
    WITH RECURSIVE filler(i) AS (
      VALUES (1) UNION ALL SELECT i + 1 FROM filler WHERE i < ?
    )
    INSERT INTO amazon_bestseller_rank_snapshot
      (category_id, asin, snapshot_date, review_count, category_name, marketplace, rank_no, title)
    SELECT 1, 'FILLER' || i, '2026-11-03', 31, 'Ice Makers', 'amazon.com', 1, 'Ice Maker' FROM filler
  `).run(1001);
}
