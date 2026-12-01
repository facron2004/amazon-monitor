import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { analyzeCategorySignals } from "@amazon-monitor/shared";
import type { CategoryMonitor } from "@amazon-monitor/shared";
import { createCategoryInsightStore } from "./category-insight-store.js";
import { createCategorySnapshotStore } from "./category-snapshot-store.js";
import { createCompetitorStore } from "./competitor-store.js";
import { keywordSchemaSql } from "./schema/keyword-schema.js";
import { categorySchemaSql } from "./schema/category-schema.js";
import { monitorSchemaSql } from "./schema/monitor-schema.js";

it("requires three strictly improving ranks in the requested category and organization", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(monitorSchemaSql);
    db.exec(categorySchemaSql);
    const addCategory = db.prepare(`INSERT INTO amazon_bestseller_category_monitor
      (id, org_id, name, marketplace, category_url) VALUES (?, ?, 'Ice Makers', 'amazon.com', 'https://www.amazon.com/Best-Sellers/zgbs')`);
    addCategory.run(1, 1);
    addCategory.run(2, 2);
    const add = db.prepare(`INSERT INTO amazon_bestseller_rank_snapshot
      (category_id, asin, snapshot_date, rank_no, review_count, title, marketplace, category_name)
      VALUES (?, ?, ?, ?, ?, 'Ice Maker', 'amazon.com', 'Ice Makers')`);
    const first = "2026-11-28";
    const second = "2026-11-29";
    const third = "2026-11-30";

    add.run(1, "RISING", first, 10, 500);
    add.run(1, "RISING", first, 40, 10000);
    add.run(1, "RISING", second, 30, 501);
    add.run(1, "RISING", third, 20, null);
    add.run(1, "NOT_RISING", first, 40, 500);
    add.run(1, "NOT_RISING", second, 30, 500);
    add.run(1, "NOT_RISING", second, 50, 500);
    add.run(1, "NOT_RISING", third, 20, 500);
    add.run(1, "UNCHANGED", first, 40, 500);
    add.run(1, "UNCHANGED", second, 30, 500);
    add.run(1, "UNCHANGED", third, 30, 500);
    add.run(1, "GAP", "2026-11-27", 50, 500);
    add.run(1, "GAP", first, 40, 500);
    add.run(1, "GAP", third, 20, 500);
    add.run(2, "GAP", first, 40, 500);
    add.run(2, "GAP", second, 30, 500);
    add.run(2, "GAP", third, 20, 500);

    const store = createCategorySnapshotStore(db);
    expect(store.getCategoryThreeDayRisingAsins(1, third, 1)).toEqual(new Set(["RISING"]));
    expect(store.getCategoryThreeDayRisingAsins(1, third, 2)).toEqual(new Set());
    expect(store.getCategoryThreeDayRisingAsins(2, third, 2)).toEqual(new Set(["GAP"]));
  } finally {
    db.close();
  }
});

it("stores the detail-page merchandising badge and monthly purchases with each BSR row", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(monitorSchemaSql);
    db.exec(categorySchemaSql);
    db.prepare(`INSERT INTO amazon_bestseller_category_monitor
      (id, org_id, name, marketplace, category_url) VALUES (1, 1, 'Ice Makers', 'amazon.com', 'https://www.amazon.com/Best-Sellers/zgbs')`).run();

    const store = createCategorySnapshotStore(db);
    store.insertCategorySnapshots([
      {
        categoryId: 1,
        categoryName: "Ice Makers",
        marketplace: "amazon.com",
        snapshotDate: "2026-12-02",
        rank: 1,
        asin: "B0BSRBADGE1",
        title: "Acme Nugget Ice Maker",
        brand: "Acme",
        imageUrl: "https://example.com/1.jpg",
        productUrl: "https://www.amazon.com/dp/B0BSRBADGE1",
        currentPrice: 199.99,
        couponText: null,
        couponValue: null,
        couponRate: null,
        finalEstimatedPrice: 199.99,
        currency: "$",
        rating: 4.7,
        reviewCount: 2500,
        iceType: "nugget",
        isPrime: true,
        dealBadge: null,
        bsrRank: 3,
        bsrCategory: "Ice Makers",
        cardBadge: "Amazon's Choice",
        boughtInPastMonth: 5000,
        detailCollectedAt: "2026-12-02T09:30:00.000Z",
        sellerText: "Sold by Acme and Fulfilled by Amazon.",
        availabilityText: "In Stock",
        ratingDistribution: { fiveStar: 62, fourStar: 25, threeStar: 8, twoStar: 3, oneStar: 2 }
      },
      {
        categoryId: 1,
        categoryName: "Ice Makers",
        marketplace: "amazon.com",
        snapshotDate: "2026-12-02",
        rank: 2,
        asin: "B0BSRPLAIN2",
        title: "Plain Ice Maker",
        brand: "Plain",
        imageUrl: "https://example.com/2.jpg",
        productUrl: "https://www.amazon.com/dp/B0BSRPLAIN2",
        currentPrice: 89.99,
        couponText: null,
        couponValue: null,
        couponRate: null,
        finalEstimatedPrice: 89.99,
        currency: "$",
        rating: null,
        reviewCount: null,
        isPrime: false,
        dealBadge: null,
        bsrRank: 9,
        bsrCategory: "Ice Makers"
      }
    ]);

    const snapshots = store.listCategorySnapshots({ categoryId: 1, date: "2026-12-02" });
    expect(snapshots.map((item) => ({
      asin: item.asin,
      cardBadge: item.cardBadge,
      boughtInPastMonth: item.boughtInPastMonth,
      detailCollectedAt: item.detailCollectedAt,
      sellerText: item.sellerText,
      availabilityText: item.availabilityText,
      ratingDistribution: item.ratingDistribution
    }))).toEqual([
      { asin: "B0BSRBADGE1", cardBadge: "Amazon's Choice", boughtInPastMonth: 5000, detailCollectedAt: "2026-12-02T09:30:00.000Z", sellerText: "Sold by Acme and Fulfilled by Amazon.", availabilityText: "In Stock", ratingDistribution: { fiveStar: 62, fourStar: 25, threeStar: 8, twoStar: 3, oneStar: 2 } },
      { asin: "B0BSRPLAIN2", cardBadge: null, boughtInPastMonth: null, detailCollectedAt: null, sellerText: null, availabilityText: null, ratingDistribution: null }
    ]);
  } finally {
    db.close();
  }
});

it("carries BSR merchandising signals into the competitor pool", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE organizations (id INTEGER PRIMARY KEY)");
    db.prepare("INSERT INTO organizations (id) VALUES (1)").run();
    db.exec(monitorSchemaSql);
    db.exec(keywordSchemaSql);
    db.exec(categorySchemaSql);
    db.prepare(`INSERT INTO amazon_bestseller_category_monitor
      (id, org_id, name, marketplace, category_url) VALUES (1, 1, 'Ice Makers', 'amazon.com', 'https://www.amazon.com/Best-Sellers/zgbs')`).run();

    const categoryStore = createCategorySnapshotStore(db);
    categoryStore.upsertCompetitorsFromCategorySnapshots([
      {
        categoryId: 1,
        categoryName: "Ice Makers",
        marketplace: "amazon.com",
        snapshotDate: "2026-12-03",
        rank: 2,
        asin: "B0BSRPOOL1",
        title: "Acme Nugget Ice Maker",
        brand: "Acme",
        imageUrl: "https://example.com/2.jpg",
        productUrl: "https://www.amazon.com/dp/B0BSRPOOL1",
        currentPrice: 149.99,
        couponText: null,
        couponValue: null,
        couponRate: null,
        finalEstimatedPrice: 149.99,
        currency: "$",
        rating: 4.5,
        reviewCount: 800,
        iceType: "nugget",
        isPrime: true,
        dealBadge: null,
        bsrRank: 6,
        bsrCategory: "Ice Makers",
        cardBadge: "Overall Pick",
        boughtInPastMonth: 2000,
        ratingDistribution: { fiveStar: 62, fourStar: 25, threeStar: 8, twoStar: 3, oneStar: 2 }
      }
    ], [], 1);

    const competitors = createCompetitorStore(db).listCompetitors({ orgId: 1 });
    expect(competitors).toHaveLength(1);
    expect(competitors[0]).toMatchObject({
      asin: "B0BSRPOOL1",
      sourceType: "category",
      cardBadge: "Overall Pick",
      boughtInPastMonth: 2000,
      ratingDistribution: { fiveStar: 62, fourStar: 25, threeStar: 8, twoStar: 3, oneStar: 2 }
    });
  } finally {
    db.close();
  }
});

it("round-trips badge-change signals through the signal log", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE organizations (id INTEGER PRIMARY KEY)");
    db.prepare("INSERT INTO organizations (id) VALUES (1)").run();
    db.exec(monitorSchemaSql);
    db.exec(keywordSchemaSql);
    db.exec(categorySchemaSql);
    db.prepare(`INSERT INTO amazon_bestseller_category_monitor
      (id, org_id, name, marketplace, category_url) VALUES (1, 1, 'Ice Makers', 'amazon.com', 'https://www.amazon.com/Best-Sellers/zgbs')`).run();

    const base = {
      categoryId: 1,
      categoryName: "Ice Makers",
      marketplace: "amazon.com",
      asin: "B0BADGESIG",
      title: "Acme Nugget Ice Maker",
      brand: "Acme",
      imageUrl: "https://example.com/1.jpg",
      productUrl: "https://www.amazon.com/dp/B0BADGESIG",
      currentPrice: 99.99,
      couponText: null,
      couponValue: null,
      couponRate: null,
      finalEstimatedPrice: 99.99,
      currency: "$",
      rating: 4.5,
      reviewCount: 1200,
      iceType: "nugget",
      isPrime: true,
      dealBadge: null,
      bsrRank: 5,
      bsrCategory: "Ice Makers",
      boughtInPastMonth: 3000,
      detailCollectedAt: "2026-12-03T09:00:00.000Z"
    };
    const categoryMonitor = (): CategoryMonitor => ({
      id: 1,
      orgId: 1,
      name: "Ice Makers",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs",
      categoryPath: null,
      crawlTopN: 100,
      status: "enabled",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      lastCollectedAt: null,
      todayStatus: "pending"
    });
    const snapshot = (overrides: Record<string, unknown>) => ({
      ...base,
      snapshotDate: "2026-12-03",
      rank: 5,
      cardBadge: "Amazon's Choice",
      ...overrides
    });
    const today = [snapshot({})];
    const yesterday = [snapshot({ snapshotDate: "2026-12-02", cardBadge: null })];

    const signals = analyzeCategorySignals({ category: categoryMonitor(), date: "2026-12-03", today, yesterday });
    const badgeSignals = signals.filter((signal) => signal.signalType.startsWith("badge_"));
    expect(badgeSignals.map((signal) => signal.signalType)).toEqual(["badge_gained"]);

    const insightStore = createCategoryInsightStore(db);
    insightStore.replaceCategorySignals(1, "2026-12-03", badgeSignals);
    const stored = insightStore.listCategorySignals({ orgId: 1, date: "2026-12-03", categoryId: 1 });
    expect(stored.map((signal) => signal.signalType)).toEqual(["badge_gained"]);
  } finally {
    db.close();
  }
});
