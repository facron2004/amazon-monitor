import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { createCompetitorStore } from "./competitor-store.js";
import { keywordSchemaSql } from "./schema/keyword-schema.js";
import { monitorSchemaSql } from "./schema/monitor-schema.js";

it("filters competitor ASINs within an organization while preserving tied marketplace order", () => {
  const db = new DatabaseSync(":memory:");
  const asin = "B0MARKET01";
  try {
    db.exec("CREATE TABLE organizations (id INTEGER PRIMARY KEY)");
    const addOrg = db.prepare("INSERT INTO organizations (id) VALUES (?)");
    addOrg.run(1);
    addOrg.run(2);
    db.exec(keywordSchemaSql);
    const add = db.prepare(`INSERT INTO amazon_competitor_pool
      (org_id, asin, marketplace, title, first_seen_date, latest_category_rank, latest_bsr_rank, latest_rank, status)
      VALUES (?, ?, ?, 'Ice Maker', ?, ?, ?, ?, ?)`);
    add.run(1, asin, "amazon.de", "2026-11-29", 14, null, 14, 1);
    add.run(1, asin, "amazon.com", "2026-11-15", 14, 8, 14, 1);
    add.run(1, asin, "amazon.co.uk", "2026-11-30", null, 14, 12, 1);
    add.run(1, asin, "amazon.ca", "2026-11-30", 14, null, null, 0);
    add.run(2, asin, "amazon.com", "2026-11-20", 14, null, 14, 1);
    for (let i = 0; i < 200; i += 1) {
      add.run(1, `FILLER${i}`, "amazon.com", "2026-11-15", i, null, null, 1);
    }

    const store = createCompetitorStore(db);
    for (const analyze of [false, true]) {
      if (analyze) db.exec("ANALYZE");
      const expected = store.listCompetitors({ orgId: 1 }).filter((item) => item.asin === asin);
      expect(expected).toHaveLength(3);
      expect(store.listCompetitors({ orgId: 1, asins: [asin, "B0MISSING1", asin] })).toEqual(expected);
    }
    expect(store.listCompetitors({ orgId: 1, asins: ["B0MISSING1"] })).toEqual([]);
    expect(store.listCompetitors({ orgId: 1, asins: [] })).toEqual([]);
  } finally {
    db.close();
  }
});

it("carries the merchandising badge and monthly purchases into the competitor pool", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE organizations (id INTEGER PRIMARY KEY)");
    db.prepare("INSERT INTO organizations (id) VALUES (1)").run();
    db.exec(monitorSchemaSql);
    db.exec(keywordSchemaSql);
    db.prepare(`INSERT INTO amazon_keyword_monitor (id, org_id, keyword, marketplace, status)
      VALUES (1, 1, 'ice maker', 'amazon.com', 1)`).run();

    const store = createCompetitorStore(db);
    const snapshot = (overrides: Record<string, unknown> = {}) => ({
      keywordId: 1,
      keyword: "ice maker",
      marketplace: "amazon.com",
      snapshotDate: "2026-12-03",
      pageNo: 1,
      positionInPage: 1,
      absoluteRank: 1,
      organicRank: 1,
      sponsoredRank: null,
      asin: "B0MERCHPOOL",
      title: "Acme Nugget Ice Maker",
      brand: "Acme",
      imageUrl: "https://example.com/1.jpg",
      productUrl: "https://www.amazon.com/dp/B0MERCHPOOL",
      currentPrice: 199.99,
      originalPrice: null,
      couponText: null,
      couponValue: null,
      couponRate: null,
      finalEstimatedPrice: 199.99,
      currency: "$",
      rating: 4.6,
      reviewCount: 1200,
      iceType: "nugget",
      isSponsored: false,
      isPrime: true,
      dealBadge: null,
      deliveryText: null,
      bsrRank: 4,
      bsrCategory: "Ice Makers",
      bsrText: null,
      bestsellerRanks: [],
      detailCollectedAt: null,
      cardBadge: "Amazon's Choice",
      boughtInPastMonth: 4000,
      sellerText: "Sold by Acme and Fulfilled by Amazon.",
      availabilityText: "In Stock",
      ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 },
      ...overrides
    });

    store.upsertCompetitorsFromSnapshots([snapshot()], 1);
    expect(store.listCompetitors({ orgId: 1 })[0]).toMatchObject({
      asin: "B0MERCHPOOL",
      cardBadge: "Amazon's Choice",
      boughtInPastMonth: 4000,
      sellerText: "Sold by Acme and Fulfilled by Amazon.",
      availabilityText: "In Stock",
      ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 }
    });

    // A later snapshot that simply did not observe the signals must not erase them.
    store.upsertCompetitorsFromSnapshots(
      [snapshot({ cardBadge: null, boughtInPastMonth: null, sellerText: null, availabilityText: null, ratingDistribution: null })],
      1
    );
    expect(store.listCompetitors({ orgId: 1 })[0]).toMatchObject({
      cardBadge: "Amazon's Choice",
      boughtInPastMonth: 4000,
      sellerText: "Sold by Acme and Fulfilled by Amazon.",
      availabilityText: "In Stock",
      ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 }
    });

    const fillers = Array.from({ length: 20 }, (_, index) => snapshot({ asin: `B0FILLER${index}` }));
    const updated = snapshot({ title: "Updated title", currentPrice: 179.99 });
    store.upsertCompetitorsFromSnapshots([snapshot(), ...fillers, updated], 1);
    const competitors = store.listCompetitors({ orgId: 1 });
    expect(competitors).toHaveLength(21);
    expect(competitors.find((item) => item.asin === updated.asin)).toMatchObject({
      title: "Updated title",
      lowestPrice: 179.99
    });

    db.exec(`CREATE TRIGGER reject_competitor_insert BEFORE INSERT ON amazon_competitor_pool
      WHEN NEW.asin = 'REJECT' BEGIN SELECT RAISE(ABORT, 'rejected competitor'); END`);
    expect(() => store.upsertCompetitorsFromSnapshots([
      snapshot({ currentPrice: 99.99 }), ...fillers, snapshot({ asin: "REJECT" })
    ], 1)).toThrow("rejected competitor");
    expect(store.listCompetitors({ orgId: 1 })).toEqual(competitors);
  } finally {
    db.close();
  }
});

it("fills best_rank for pool rows that predate the first keyword sighting", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE organizations (id INTEGER PRIMARY KEY)");
    db.prepare("INSERT INTO organizations (id) VALUES (1)").run();
    db.exec(monitorSchemaSql);
    db.exec(keywordSchemaSql);
    db.prepare(`INSERT INTO amazon_keyword_monitor (id, org_id, keyword, marketplace, status)
      VALUES (1, 1, 'ice maker', 'amazon.com', 1)`).run();
    const store = createCompetitorStore(db);
    const snapshot = (overrides: Record<string, unknown> = {}) => ({
      keywordId: 1,
      keyword: "ice maker",
      marketplace: "amazon.com",
      snapshotDate: "2026-12-03",
      pageNo: 1,
      positionInPage: 1,
      absoluteRank: 7,
      organicRank: 7,
      sponsoredRank: null,
      asin: "B0MANUAL01",
      title: "Acme Nugget Ice Maker",
      brand: "Acme",
      imageUrl: "https://example.com/1.jpg",
      productUrl: "https://www.amazon.com/dp/B0MANUAL01",
      currentPrice: 199.99,
      originalPrice: null,
      couponText: null,
      couponValue: null,
      couponRate: null,
      finalEstimatedPrice: 199.99,
      currency: "$",
      rating: 4.6,
      reviewCount: 1200,
      iceType: "nugget",
      isSponsored: false,
      isPrime: true,
      dealBadge: null,
      deliveryText: null,
      bsrRank: 4,
      bsrCategory: "Ice Makers",
      bsrText: null,
      bestsellerRanks: [],
      detailCollectedAt: null,
      cardBadge: null,
      boughtInPastMonth: null,
      sellerText: null,
      availabilityText: null,
      ratingDistribution: null,
      ...overrides
    });

    // A manual competitor starts with best_rank = NULL. The first keyword
    // sighting has to fill it in, exactly like the category upsert does.
    store.createManualCompetitor({ asin: "B0MANUAL01", marketplace: "amazon.com", title: "Manual" }, 1);
    expect(store.listCompetitors({ orgId: 1 })[0]).toMatchObject({ asin: "B0MANUAL01", bestRank: null });

    store.upsertCompetitorsFromSnapshots([snapshot()], 1);
    expect(store.listCompetitors({ orgId: 1 })[0]).toMatchObject({
      asin: "B0MANUAL01",
      bestRank: 7,
      latestRank: 7
    });

    // A worse later rank keeps the all-time best instead of replacing it.
    store.upsertCompetitorsFromSnapshots([snapshot({ absoluteRank: 12, organicRank: 12 })], 1);
    expect(store.listCompetitors({ orgId: 1 })[0]).toMatchObject({ bestRank: 7, latestRank: 12 });
  } finally {
    db.close();
  }
});

it("rejects manual competitors whose marketplace is not an Amazon domain", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE organizations (id INTEGER PRIMARY KEY)");
    db.prepare("INSERT INTO organizations (id) VALUES (1)").run();
    db.exec(keywordSchemaSql);
    const store = createCompetitorStore(db);

    // latest_product_url is composed from marketplace, so an unvalidated value
    // stores an arbitrary host that the UI renders as "open on Amazon".
    expect(() => store.createManualCompetitor(
      { asin: "B0EVIL0001", marketplace: "evil.example", title: "Not Amazon" }, 1
    )).toThrow(/Amazon domain/);
    expect(store.listCompetitors({ orgId: 1 })).toEqual([]);

    expect(() => store.createManualCompetitor(
      { asin: "B0EVIL0002", marketplace: "169.254.169.254", title: "Metadata" }, 1
    )).toThrow(/Amazon domain/);

    // Amazon-owned hosts (incl. legacy / non-whitelisted ones) still work.
    for (const marketplace of ["amazon.com", "www.amazon.de", "m.amazon.com", "amazon.in"]) {
      expect(store.createManualCompetitor(
        { asin: `B0OK${marketplace.replace(/[^a-z]/g, "").toUpperCase()}`, marketplace, title: "OK" }, 1
      )).toMatchObject({ marketplace });
    }
  } finally {
    db.close();
  }
});
