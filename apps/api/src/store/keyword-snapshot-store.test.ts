import { DatabaseSync } from "node:sqlite";
import type { SerpSnapshot } from "@amazon-monitor/shared";
import { expect, it, vi } from "vitest";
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

it("stores search-card merchandising signals and rolls back failed snapshot batches", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(monitorSchemaSql);
    db.exec(keywordSchemaSql);
    db.prepare(`INSERT INTO amazon_keyword_monitor (id, org_id, keyword, marketplace, status)
      VALUES (1, 1, 'ice maker', 'amazon.com', 1)`).run();

    const store = createKeywordSnapshotStore(db);
    const items: SerpSnapshot[] = [
      {
        keywordId: 1,
        keyword: "ice maker",
        marketplace: "amazon.com",
        snapshotDate: "2026-12-01",
        pageNo: 1,
        positionInPage: 1,
        absoluteRank: 1,
        organicRank: 1,
        sponsoredRank: null,
        asin: "B0CHOICE01",
        title: "Acme Nugget Ice Maker",
        brand: "Acme",
        imageUrl: "https://example.com/1.jpg",
        productUrl: "https://www.amazon.com/dp/B0CHOICE01",
        currentPrice: 89.99,
        currency: "$",
        couponText: null,
        rating: 4.6,
        reviewCount: 1200,
        isSponsored: false,
        isPrime: true,
        dealBadge: null,
        deliveryText: null,
        couponValue: null,
        couponRate: null,
        finalEstimatedPrice: 89.99,
        bsrRank: null,
        bsrCategory: null,
        bsrText: null,
        bestsellerRanks: [],
        detailCollectedAt: null,
        cardBadge: "Amazon's Choice",
        boughtInPastMonth: 2000,
        sellerText: "Sold by Acme and Fulfilled by Amazon.",
        availabilityText: "In Stock",
        ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 },
        hasAplusContent: true,
        hasVideo: false,
        hasBrandStory: true,
        dateFirstAvailable: "2024-06-21"
      },
      {
        keywordId: 1,
        keyword: "ice maker",
        marketplace: "amazon.com",
        snapshotDate: "2026-12-01",
        pageNo: 1,
        positionInPage: 2,
        absoluteRank: 2,
        organicRank: 2,
        sponsoredRank: null,
        asin: "B0PLAIN01",
        title: "Plain Ice Maker",
        brand: "Plain",
        imageUrl: "https://example.com/2.jpg",
        productUrl: "https://www.amazon.com/dp/B0PLAIN01",
        currentPrice: 49.99,
        currency: "$",
        couponText: null,
        rating: null,
        reviewCount: null,
        isSponsored: false,
        isPrime: false,
        dealBadge: null,
        deliveryText: null,
        couponValue: null,
        couponRate: null,
        finalEstimatedPrice: 49.99,
        bsrRank: null,
        bsrCategory: null,
        bsrText: null,
        bestsellerRanks: [],
        detailCollectedAt: null
      }
    ];
    store.insertSnapshots(items);

    const snapshots = store.listSnapshots({ keywordId: 1, date: "2026-12-01" });
    expect(snapshots.map((item) => ({
      asin: item.asin,
      cardBadge: item.cardBadge,
      boughtInPastMonth: item.boughtInPastMonth,
      sellerText: item.sellerText,
      availabilityText: item.availabilityText,
      ratingDistribution: item.ratingDistribution,
      hasAplusContent: item.hasAplusContent,
      hasVideo: item.hasVideo,
      hasBrandStory: item.hasBrandStory,
      dateFirstAvailable: item.dateFirstAvailable
    }))).toEqual([
      { asin: "B0CHOICE01", cardBadge: "Amazon's Choice", boughtInPastMonth: 2000, sellerText: "Sold by Acme and Fulfilled by Amazon.", availabilityText: "In Stock", ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 }, hasAplusContent: true, hasVideo: false, hasBrandStory: true, dateFirstAvailable: "2024-06-21" },
      { asin: "B0PLAIN01", cardBadge: null, boughtInPastMonth: null, sellerText: null, availabilityText: null, ratingDistribution: null, hasAplusContent: null, hasVideo: null, hasBrandStory: null, dateFirstAvailable: null }
    ]);

    const batch = Array.from({ length: 41 }, (_, index) => ({
      ...items[0],
      snapshotDate: "2026-12-02",
      asin: `B0BATCH${String(index).padStart(3, "0")}`,
      positionInPage: index + 1,
      absoluteRank: index + 1,
      organicRank: index + 1
    }));
    const prepare = vi.spyOn(db, "prepare");
    store.insertSnapshots(batch);
    // The two full batches share a statement, and the remainder uses one more.
    const inserts = prepare.mock.calls.filter(([sql]) => sql.includes("INSERT INTO amazon_keyword_serp_snapshot"));
    expect(inserts).toHaveLength(2);
    const readAsins = db.prepare("SELECT asin FROM amazon_keyword_serp_snapshot WHERE snapshot_date = ? ORDER BY id");
    expect(readAsins.all("2026-12-02").map((row) => row.asin)).toEqual(batch.map((item) => item.asin));

    db.exec(`CREATE TRIGGER reject_snapshot_fixture BEFORE INSERT ON amazon_keyword_serp_snapshot
      WHEN NEW.asin = 'B0BATCH040' BEGIN SELECT RAISE(ABORT, 'Invalid snapshot fixture'); END;`);
    expect(() => store.insertSnapshots(batch.map((item) => ({ ...item, snapshotDate: "2026-12-03" })))).toThrow("Invalid snapshot fixture");
    expect(readAsins.all("2026-12-03")).toEqual([]);
    expect(readAsins.all("2026-12-02")).toHaveLength(batch.length);
  } finally {
    db.close();
  }
});

it("round-trips per-page SERP result headers and replaces them on rerun", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(monitorSchemaSql);
    db.exec(keywordSchemaSql);
    db.prepare(`INSERT INTO amazon_keyword_monitor (id, org_id, keyword, marketplace, status)
      VALUES (1, 1, 'ice maker', 'amazon.com', 1)`).run();
    db.prepare(`INSERT INTO amazon_keyword_serp_snapshot (keyword_id, keyword, marketplace, snapshot_date, asin)
      VALUES (1, 'ice maker', 'amazon.com', '2026-12-05', 'B0ORIGINAL')`).run();
    const store = createKeywordSnapshotStore(db);
    const summary = (pageNo: number, resultStart: number, resultEnd: number, resultTotal: number) => ({
      keywordId: 1,
      keyword: "ice maker",
      marketplace: "amazon.com",
      snapshotDate: "2026-12-05",
      pageNo,
      resultStart,
      resultEnd,
      resultTotal,
      resultsPerPage: 16,
      resultText: `${resultStart}-${resultEnd} of over ${resultTotal} results for "ice maker"`
    });

    store.replaceKeywordSerpSummaries(1, "2026-12-05", [summary(1, 1, 16, 20000), summary(2, 17, 32, 20000)]);
    const rows = store.listKeywordSerpSummaries({ keywordId: 1, date: "2026-12-05" });
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => ({ pageNo: row.pageNo, resultTotal: row.resultTotal, resultsPerPage: row.resultsPerPage }))).toEqual([
      { pageNo: 1, resultTotal: 20000, resultsPerPage: 16 },
      { pageNo: 2, resultTotal: 20000, resultsPerPage: 16 }
    ]);
    expect(rows[0].resultText).toContain("over 20000 results");

    const scope = { keywordId: 1, date: "2026-12-05" };
    const [snapshot] = store.listSnapshots(scope);
    const rerun = { ...snapshot, asin: "B0REPEATED" };
    store.replaceKeywordSerpForDate(1, scope.date, [rerun], [summary(1, 1, 16, 20500), summary(1, 1, 16, 21000)]);
    const saved = store.listKeywordSerpSummaries(scope);
    expect(saved).toMatchObject([
      { pageNo: 1, resultTotal: 21000 }
    ]);
    expect(store.listSnapshots(scope)).toMatchObject([{ asin: rerun.asin }]);

    db.exec(`CREATE TRIGGER reject_serp_summary BEFORE INSERT ON amazon_keyword_serp_summary
      WHEN NEW.result_total = 999 BEGIN SELECT RAISE(ABORT, 'Invalid SERP summary'); END`);
    expect(() => store.replaceKeywordSerpForDate(1, scope.date, [snapshot], [summary(1, 1, 16, 999)]))
      .toThrow("Invalid SERP summary");
    expect(store.listKeywordSerpSummaries(scope)).toEqual(saved);
    expect(store.listSnapshots(scope)).toMatchObject([{ asin: rerun.asin }]);
  } finally {
    db.close();
  }
});

it("reads the last available keyword snapshot before a date in one statement", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(monitorSchemaSql);
    db.exec(keywordSchemaSql);
    db.exec(`INSERT INTO amazon_keyword_monitor(id, org_id, keyword, marketplace) VALUES
      (1, 1, 'ice maker', 'amazon.com'), (2, 2, 'countertop machine', 'amazon.com')`);
    const add = db.prepare(`INSERT INTO amazon_keyword_serp_snapshot
      (keyword_id, keyword, marketplace, snapshot_date, asin, absolute_rank)
      VALUES (?, 'ice maker', 'amazon.com', ?, ?, ?)`);
    add.run(1, "2026-11-28", "B0OLD", 1);
    add.run(1, "2026-11-30", "B0RANK2", 2);
    add.run(2, "2026-12-01", "B0OTHER", 1);
    add.run(1, "2026-11-30", "B0RANK1", 1);
    add.run(1, "2026-12-02", "B0CURRENT", 1);
    const store = createKeywordSnapshotStore(db);
    const prepare = vi.spyOn(db, "prepare");

    expect(store.getPreviousSnapshots(1, "2026-12-02").map(({ asin }) => asin)).toEqual(["B0RANK1", "B0RANK2"]);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(store.getPreviousSnapshots(1, "2026-11-28")).toEqual([]);
  } finally {
    db.close();
  }
});

it("aggregates daily ads, badges and coupons for the SERP competition view", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(monitorSchemaSql);
    db.exec(keywordSchemaSql);
    db.prepare(`INSERT INTO amazon_keyword_monitor (id, org_id, keyword, marketplace, status)
      VALUES (1, 1, 'ice makers', 'amazon.com', 1)`).run();
    const addSnapshot = db.prepare(`INSERT INTO amazon_keyword_serp_snapshot
      (keyword_id, keyword, marketplace, asin, snapshot_date, is_sponsored, card_badge, coupon_text)
      VALUES (1, 'ice makers', 'amazon.com', ?, ?, ?, ?, ?)`);
    addSnapshot.run("B0COMP0001", "2026-11-28", 1, "Amazon's Choice", null);
    addSnapshot.run("B0COMP0002", "2026-11-28", 0, null, "Save 10%");
    addSnapshot.run("B0COMP0003", "2026-11-28", 0, null, null);
    addSnapshot.run("B0COMP0004", "2026-11-29", 1, null, null);
    addSnapshot.run("B0COMP0005", "2026-11-29", 1, "Best Seller", "Save 5%");

    const store = createKeywordSnapshotStore(db);
    expect(store.listKeywordCompetition(1, "2026-11-28", "2026-11-29")).toEqual([
      { date: "2026-11-28", cardCount: 3, sponsoredCount: 1, badgeCount: 1, couponCount: 1 },
      { date: "2026-11-29", cardCount: 2, sponsoredCount: 2, badgeCount: 1, couponCount: 1 }
    ]);
    expect(store.listKeywordCompetition(1, "2026-12-01", "2026-12-02")).toEqual([]);
  } finally {
    db.close();
  }
});
