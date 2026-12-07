import { DatabaseSync } from "node:sqlite";
import type { BsrRankHistory } from "@amazon-monitor/shared";
import { expect, it, vi } from "vitest";
import { createBsrStore } from "./bsr-store.js";
import { categorySchemaSql } from "./schema/category-schema.js";
import { monitorSchemaSql } from "./schema/monitor-schema.js";

it("reads only the matching baseline for a legacy keyword scope without a source ID", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(categorySchemaSql);
    const insert = db.prepare(`INSERT INTO amazon_bsr_rank_history
      (snapshot_date, source_type, source_id, source_name, marketplace, asin, title, category, rank_no)
      VALUES (?, 'keyword_detail', NULL, 'Legacy keyword', 'amazon.com', 'B0FIXTURE1', 'Fixture', ?, ?)`);
    insert.run("2026-11-29", "Ice Makers", 5);
    insert.run("2026-12-01", "Other category", 6);
    insert.run("2026-12-03", "Ice Makers", 2);

    const store = createBsrStore(db);
    const prepare = vi.spyOn(db, "prepare");
    expect(store.listBsrRankChanges({ date: "2026-12-03" })).toMatchObject([{
      previousDate: "2026-11-29", sourceId: null, category: "Ice Makers",
      previousRank: 5, currentRank: 2, rankChange: 3, changeType: "rank_up"
    }]);
    expect(prepare).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});

it("replaces BSR history in batches without reordering updates or losing prior history on failure", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(monitorSchemaSql);
    db.exec(categorySchemaSql);
    db.prepare(`INSERT INTO amazon_bestseller_category_monitor (id, name, marketplace, category_url, crawl_top_n)
      VALUES (?, ?, ?, ?, ?)`).run(1, "Fixture", "amazon.com", "https://www.amazon.com/Best-Sellers/zgbs", 41);
    const scope = { date: "2026-12-03", sourceType: "category_bestseller", sourceId: 1 } as const;
    const items = Array.from({ length: 41 }, (_, index): BsrRankHistory => ({
      snapshotDate: scope.date, sourceType: scope.sourceType, sourceId: scope.sourceId, sourceName: "Fixture",
      marketplace: "amazon.com", asin: `B0RANK${String(index).padStart(4, "0")}`, title: "Original",
      brand: null, category: "Fixture", rank: index + 1, rankUrl: null, productUrl: null,
      currentPrice: 100, parentRank: null, isSpecificRank: true
    }));
    const updated = { ...items[0], title: "Updated" };
    const store = createBsrStore(db);
    const prepare = vi.spyOn(db, "prepare");
    store.replaceBsrRankHistoryForDate({ ...scope, items: [items[0], items[1], updated, ...items.slice(2)] });
    const writes = prepare.mock.calls.filter(([sql]) => sql.includes("INSERT INTO amazon_bsr_rank_history"));
    expect(writes.some(([sql]) => (sql.match(/\?/g)?.length ?? 0) > 15)).toBe(true);
    const history = store.listBsrRankHistory(scope);
    const quality = store.listBsrSnapshotQuality(scope);
    expect(history.map((item) => item.asin)).toEqual(items.map((item) => item.asin));
    expect(history[0]).toMatchObject(updated);
    expect(quality).toEqual([expect.objectContaining({ actualCount: 41, uniqueRankCount: 41, qualityStatus: "ok" })]);

    db.exec(`CREATE TRIGGER reject_bsr_fixture BEFORE INSERT ON amazon_bsr_rank_history
      WHEN NEW.asin = 'B0INVALID' BEGIN SELECT RAISE(ABORT, 'Invalid BSR fixture'); END;`);
    expect(() => store.replaceBsrRankHistoryForDate({
      ...scope, items: [...items, { ...items[0], asin: "B0INVALID" }]
    })).toThrow("Invalid BSR fixture");
    expect(store.listBsrRankHistory(scope)).toEqual(history);
    expect(store.listBsrSnapshotQuality(scope)).toEqual(quality);
  } finally {
    db.close();
  }
});

it("batches keyword quality across categories and rolls back a failed later batch", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(categorySchemaSql);
    const store = createBsrStore(db);
    const scope = { date: "2026-12-03", sourceType: "keyword_detail", sourceId: 1 } as const;
    const items = Array.from({ length: 25 }, (_, index): BsrRankHistory => ({
      snapshotDate: scope.date, sourceType: scope.sourceType, sourceId: scope.sourceId, sourceName: "Fixture",
      marketplace: "amazon.com", asin: `B0Q${String(index).padStart(7, "0")}`, title: "Original",
      brand: null, category: `Category ${String(index).padStart(2, "0")}`, rank: 1,
      rankUrl: null, productUrl: null, currentPrice: 100, parentRank: null, isSpecificRank: true
    }));
    items.push({ ...items[0], asin: "B0Q0000100", sourceName: "Renamed fixture", marketplace: "amazon.ca", rank: 2 });
    const prepare = vi.spyOn(db, "prepare");
    store.replaceBsrRankHistoryForDate({ ...scope, items });
    expect(prepare.mock.calls.some(([sql]) => sql.includes("INSERT INTO amazon_bsr_snapshot_quality")
      && (sql.match(/\?/g)?.length ?? 0) > 14)).toBe(true);
    const before = store.listBsrSnapshotQuality(scope);
    expect(before).toHaveLength(25);
    expect(before.find((row) => row.category === items[0].category)).toMatchObject({
      sourceName: "Renamed fixture", marketplace: "amazon.ca", expectedCount: null,
      actualCount: 1, minRank: 2, qualityStatus: "ok"
    });

    const ranksBefore = store.listBsrRankHistory(scope);
    db.exec(`CREATE TRIGGER reject_quality_fixture BEFORE INSERT ON amazon_bsr_snapshot_quality
      WHEN NEW.category = 'ZZ rejected' BEGIN SELECT RAISE(ABORT, 'Invalid quality fixture'); END;`);
    expect(() => store.replaceBsrRankHistoryForDate({
      ...scope,
      items: [...items, { ...items[0], category: "ZZ rejected", asin: "B0Q0000101" }]
    })).toThrow("Invalid quality fixture");
    expect(store.listBsrRankHistory(scope)).toEqual(ranksBefore);
    expect(store.listBsrSnapshotQuality(scope)).toEqual(before);
  } finally {
    db.close();
  }
});
