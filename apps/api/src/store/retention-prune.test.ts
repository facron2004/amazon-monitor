import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";

function seedKeyword(db: DatabaseSync): number {
  const result = db.prepare(
    "INSERT INTO amazon_keyword_monitor (org_id, keyword, marketplace, status) VALUES (1, 'ice maker', 'amazon.com', 1)"
  ).run();
  return Number(result.lastInsertRowid);
}

function insertSerp(db: DatabaseSync, keywordId: number, date: string, asin: string): void {
  db.prepare(
    "INSERT INTO amazon_keyword_serp_snapshot (keyword_id, keyword, marketplace, snapshot_date, page_no, position_in_page, absolute_rank, asin) VALUES (?, 'ice maker', 'amazon.com', ?, 1, 1, 1, ?)"
  ).run(keywordId, date, asin);
}

function seedCategory(db: DatabaseSync): number {
  const result = db.prepare(
    "INSERT INTO amazon_bestseller_category_monitor (org_id, name, marketplace, category_url, crawl_top_n) VALUES (1, 'Alert', 'amazon.com', 'https://www.amazon.com/Best-Sellers/zgbs/1', 100)"
  ).run();
  return Number(result.lastInsertRowid);
}

describe("snapshot retention pruning", () => {
  it("deletes only snapshots older than the cutoff, scoped by keyword owner", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keywordId = seedKeyword(db);
    insertSerp(db, keywordId, "2026-01-01", "B0OLD00001");
    insertSerp(db, keywordId, "2026-01-02", "B0OLD00002");
    insertSerp(db, keywordId, "2026-12-03", "B0NEW00001");

    expect(store.pruneSnapshotsBefore("2026-06-01")).toBe(2);
    expect(store.pruneSnapshotsBefore("2026-06-01")).toBe(0);
    expect(store.listSnapshots({ keywordId }).map((row) => row.asin)).toEqual(["B0NEW00001"]);

    db.close();
  });

  it("prunes category BSR snapshots by date", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const categoryId = seedCategory(db);
    const snapshot = db.prepare(
      `INSERT INTO amazon_bestseller_rank_snapshot (category_id, category_name, marketplace, snapshot_date, rank_no, asin, title)
       VALUES (?, 'Alert', 'amazon.com', ?, 1, ?, ?)`,
    );
    snapshot.run(categoryId, "2026-01-01", "B0CAT00001", "Old");
    snapshot.run(categoryId, "2026-12-03", "B0CAT00002", "New");

    expect(store.pruneCategorySnapshotsBefore("2026-06-01")).toBe(1);
    const remaining = db.prepare("SELECT asin FROM amazon_bestseller_rank_snapshot").all() as Array<{ asin: string }>;
    expect(remaining.map((row) => row.asin)).toEqual(["B0CAT00002"]);

    db.close();
  });
});
