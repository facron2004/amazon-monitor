import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createKeywordSnapshotStore, serpKeywordCountsByAsinMarket } from "./keyword-snapshot-store.js";
import { keywordSchemaSql } from "./schema/keyword-schema.js";
import { monitorSchemaSql } from "./schema/monitor-schema.js";

it("finds history lows in populated databases by organization and retains zero and missing prices", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(monitorSchemaSql);
    db.exec(keywordSchemaSql);
    db.exec("DROP INDEX idx_keyword_price_low_lookup");
    const addMonitor = db.prepare(`INSERT INTO amazon_keyword_monitor (id, org_id, keyword, marketplace, status)
      VALUES (?, ?, ?, ?, ?)`);
    addMonitor.run(1, 1, "ice makers", "amazon.com", 1);
    addMonitor.run(2, 1, "ice machine", "amazon.co.uk", 0);
    addMonitor.run(3, 2, "ice makers", "amazon.com", 1);
    const addSnapshot = db.prepare(`INSERT INTO amazon_keyword_serp_snapshot
      (keyword_id, keyword, marketplace, asin, snapshot_date, current_price)
      VALUES (?, 'ice makers', ?, ?, ?, ?)`);
    addSnapshot.run(1, "amazon.com", "B0HISTORY1", "2026-11-28", 100);
    addSnapshot.run(1, "amazon.com", "B0HISTORY1", "2026-11-30", null);
    addSnapshot.run(2, "amazon.co.uk", "B0HISTORY1", "2026-11-29", 95);
    addSnapshot.run(3, "amazon.com", "B0HISTORY1", "2026-11-29", 75);
    addSnapshot.run(99, "amazon.com", "B0HISTORY1", "2026-11-29", 10);
    addSnapshot.run(1, "amazon.com", "B0FREE0001", "2026-11-29", 0);
    addSnapshot.run(1, "amazon.com", "B0NULL0001", "2026-11-29", null);
    addSnapshot.run(3, "amazon.com", "B0OTHER001", "2026-11-29", 80);
    db.exec(keywordSchemaSql);

    const store = createKeywordSnapshotStore(db);
    const asins = ["B0HISTORY1", "B0FREE0001", "B0NULL0001", "B0OTHER001", "B0MISSING1", "B0HISTORY1"];
    const expected = { B0HISTORY1: 95, B0FREE0001: 0, B0NULL0001: null, B0OTHER001: null, B0MISSING1: null };
    expect(store.getHistoryLowestPrices(asins, 1)).toEqual(expected);
    expect(store.getHistoryLowestPrices(asins, 2)).toEqual({
      ...expected, B0HISTORY1: 75, B0FREE0001: null, B0OTHER001: 80
    });
    expect(store.getHistoryLowestPrices(asins)).toEqual({
      ...expected, B0HISTORY1: 10, B0OTHER001: 80
    });
    expect(store.getHistoryLowestPrices([], 1)).toEqual({});

    store.deleteSnapshotsForKeywordDate(2, "2026-11-29");
    expect(store.getHistoryLowestPrices(["B0HISTORY1"], 1)).toEqual({ B0HISTORY1: 100 });
  } finally {
    db.close();
  }
});

it("counts stored keyword texts across dates and renamed monitors within each organization and marketplace", () => {
  const db = new DatabaseSync(":memory:");
  const asin = "B0TERMS001";
  try {
    db.exec(monitorSchemaSql);
    db.exec(keywordSchemaSql);
    const addMonitor = db.prepare(`INSERT INTO amazon_keyword_monitor (id, org_id, keyword, marketplace, status)
      VALUES (?, ?, ?, 'amazon.com', ?)`);
    addMonitor.run(1, 1, "Current monitor name", 1);
    addMonitor.run(2, 1, "Disabled monitor", 0);
    addMonitor.run(3, 2, "Other organization", 1);
    const addSnapshot = db.prepare(`INSERT INTO amazon_keyword_serp_snapshot
      (keyword_id, keyword, marketplace, asin, snapshot_date)
      VALUES (?, ?, ?, ?, ?)`);
    addSnapshot.run(1, "Old Ice Maker", "amazon.com", asin, "2026-11-27");
    addSnapshot.run(1, "Old Ice Maker", "amazon.com", asin, "2026-11-28");
    addSnapshot.run(1, "Ice Maker", "amazon.com", asin, "2026-11-29");
    addSnapshot.run(2, "Ice Maker", "amazon.com", asin, "2026-11-29");
    addSnapshot.run(2, "ice maker", "amazon.com", asin, "2026-11-30");
    addSnapshot.run(3, "Other term", "amazon.com", asin, "2026-11-29");
    addSnapshot.run(99, "Orphan term", "amazon.com", asin, "2026-11-29");
    addSnapshot.run(1, "UK term", "amazon.co.uk", asin, "2026-11-29");

    const us = { asin, marketplace: "amazon.com" };
    const uk = { asin, marketplace: "amazon.co.uk" };
    const missing = { asin: "B0MISSING1", marketplace: "amazon.com" };
    const items = [us, missing, uk, us];
    const counts = (usCount: number, ukCount: number) => new Map([
      ["amazon.com:B0MISSING1", 0], [`amazon.co.uk:${asin}`, ukCount], [`amazon.com:${asin}`, usCount]
    ]);
    expect(serpKeywordCountsByAsinMarket(db, items, 1)).toEqual(counts(3, 1));
    expect(serpKeywordCountsByAsinMarket(db, items, 2)).toEqual(counts(1, 0));
    expect(serpKeywordCountsByAsinMarket(db, items)).toEqual(counts(5, 1));
    expect(serpKeywordCountsByAsinMarket(db, [], 1)).toEqual(new Map());

    const store = createKeywordSnapshotStore(db);
    store.deleteSnapshotsForKeywordDate(2, "2026-11-30");
    expect(serpKeywordCountsByAsinMarket(db, items, 1)).toEqual(counts(2, 1));
    addSnapshot.run(2, "Ice Maker", "amazon.com", asin, "2026-11-30");
    expect(serpKeywordCountsByAsinMarket(db, items, 1)).toEqual(counts(2, 1));
  } finally {
    db.close();
  }
});
