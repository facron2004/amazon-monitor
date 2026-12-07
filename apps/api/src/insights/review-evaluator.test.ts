import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { decorateBestsellerSnapshots } from "@amazon-monitor/shared";
import type { BestSellerProductInput, CategoryMonitor, InsightEventInput } from "@amazon-monitor/shared";
import type { AmazonBestSellerCollector, CollectedBestSellerPage } from "../category-pipeline.js";
import { runCategoryCollectionForMonitor } from "../category-pipeline.js";
import { createStore, initSchema } from "../store.js";
import { evaluateDueInsightEventReviews } from "./review-evaluator.js";

class ControlledBestSellerCollector implements AmazonBestSellerCollector {
  constructor(private readonly productsByDate: Record<string, BestSellerProductInput[]>) {}

  async collect(category: CategoryMonitor, date: string): Promise<CollectedBestSellerPage[]> {
    return [{ pageNo: 1, url: category.categoryUrl, products: this.productsByDate[date] ?? [] }];
  }
}

describe("evaluateDueInsightEventReviews", () => {
  it("releases claims and rolls back all review writes when a later note batch fails", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const date = "2026-06-22";
      const events = store.upsertInsightEvents(Array.from({ length: 22 }, (_, index) => ({
        ...sampleRouteLikeEvent(), id: `review-${String(index).padStart(2, "0")}`, categoryId: null
      })));
      db.exec(`CREATE TRIGGER reject_review_batch BEFORE INSERT ON insight_event_notes
        WHEN NEW.event_id = 'review-21' BEGIN SELECT RAISE(ABORT, 'review batch rejected'); END`);
      const prepare = vi.spyOn(db, "prepare");
      expect(() => evaluateDueInsightEventReviews(store, date)).toThrow("review batch rejected");
      expect(store.listReviewDueEvents(date)).toEqual(events);
      expect(store.listInsightEventNotes(events[0].id)).toEqual([]);
      expect(db.prepare("SELECT COUNT(*) AS count FROM insight_review_claims").get()?.count).toBe(0);
      const notes = prepare.mock.calls.filter(([sql]) => sql.includes("INSERT INTO insight_event_notes"));
      expect(notes.some(([sql]) => (sql.match(/\?/g)?.length ?? 0) > 5)).toBe(true);

      db.exec("DROP TRIGGER reject_review_batch");
      const reviewed = evaluateDueInsightEventReviews(store, date);
      expect(reviewed.map((event) => event.id)).toEqual(events.map((event) => event.id));
      expect(reviewed.every((event) => event.reviewResult === "UNCLEAR")).toBe(true);
      expect(store.listInsightEventNotes(events[0].id)).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it("reuses category evidence within a batch and separates scopes", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const otherOrg = store.createOrganization({ name: "Other review team" });
      const date = "2026-06-22";
      const asin = "B0EVIDENCE";
      const nullPriceAsin = "B0NULLPRC1";
      const missingPriceAsin = "B0NOPRICE1";
      const base = sampleRouteLikeEvent();
      const categories = ["First", "Second"].map((name) => store.createCategoryMonitor({
        name, marketplace: "amazon.com", categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs", crawlTopN: 100
      }));
      const [first, second] = categories;
      for (const [category, rank] of [[first, 15], [second, 75]] as const) {
        const products = [product(rank, asin, "Ice Maker", "Acme", 100, null, null, 200)];
        if (category.id === first.id) {
          products.push(product(65, nullPriceAsin, "No Current Price", "Acme", 100, null, null, 200));
          products.push(product(66, missingPriceAsin, "No Price Record", "Acme", 100, null, null, 200));
        }
        const snapshots = decorateBestsellerSnapshots({
          categoryId: category.id, categoryName: category.name, marketplace: category.marketplace, snapshotDate: date,
          products
        });
        store.insertCategorySnapshots(snapshots);
        store.replaceProductPriceHistoryForDate(category.id, date, [
          { ...snapshots[0], currentPrice: category.id === first.id ? 80 : 120 },
          ...(category.id === first.id ? [{ ...snapshots[1], currentPrice: null }] : [])
        ], []);
      }
      const newEvent = (id: string, categoryId: number, orgId = 1) =>
        store.upsertInsightEvent({ ...base, id, categoryId, orgId, asin });
      const byAsin = [
        newEvent("first-rank", first.id), newEvent("another-first-rank", first.id),
        newEvent("second-rank", second.id), newEvent("foreign-category-by-legacy-id", first.id, otherOrg.id)
      ];
      const byBrand = ["Acme", "A second brand"].map((brand, index) => store.upsertInsightEvent({
        ...base, id: `brand-event-${index}`, categoryId: first.id, orgId: 1, asin: null, brand, eventType: "BRAND_MATRIX_SURGE"
      }));
      const priceDrops = [nullPriceAsin, missingPriceAsin].map((dropAsin) => store.upsertInsightEvent({
        ...base, id: `price-drop-${dropAsin}`, categoryId: first.id, asin: dropAsin, eventType: "PRICE_DROP",
        evidence: { ...base.evidence, priceAfter: 100 }
      }));
      const snapshots = vi.spyOn(store, "listCategorySnapshots");
      const prices = vi.spyOn(store, "listProductPriceHistory");
      const reviewPrices = vi.spyOn(store, "getCategoryReviewPrices");
      const brands = vi.spyOn(store, "listBrandMatrix");

      const reviewed = new Map(evaluateDueInsightEventReviews(store, date).map((event) => [event.id, event]));

      expect(byAsin.map((event) => reviewed.get(event.id)?.reviewResult)).toEqual(["CONFIRMED", "CONFIRMED", "CONTINUING", "UNCLEAR"]);
      expect(byBrand.map((event) => reviewed.get(event.id)?.reviewResult)).toEqual(["FAILED", "FAILED"]);
      expect(reviewed.get(byAsin[0].id)?.userNote).toContain("当前价格 $80");
      expect(reviewed.get(byAsin[2].id)?.userNote).toContain("当前价格 $120");
      expect(reviewed.get(byAsin[3].id)?.userNote).not.toContain("当前价格");
      expect(reviewed.get(priceDrops[0].id)).toMatchObject({ reviewResult: "CONFIRMED", userNote: expect.stringContaining("当前价格 暂无") });
      expect(reviewed.get(priceDrops[1].id)?.reviewResult).toBe("CONFIRMED");
      expect(reviewed.get(priceDrops[1].id)?.userNote).not.toContain("当前价格");
      expect(snapshots).toHaveBeenCalledTimes(3);
      expect(prices).not.toHaveBeenCalled();
      expect(reviewPrices.mock.calls).toEqual([[first.id, date, 1], [second.id, date, 1]]);
      expect(brands).toHaveBeenCalledOnce();
    } finally {
      db.close();
    }
  });

  it("marks due reviews from current category evidence", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const category = store.createCategoryMonitor({
      name: "Ice Makers",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/Best-Sellers-Ice-Makers/zgbs",
      crawlTopN: 3,
      status: "enabled"
    });
    const collector = new ControlledBestSellerCollector({
      "2026-06-18": [
        product(1, "B0STEADY01", "Steady Ice Maker", "Steady", 199, null, null, 500),
        product(2, "B0PRICE001", "Acme Ice Maker", "Acme", 220, null, null, 600),
        product(3, "B0OLD00001", "Old Ice Maker", "Old", 180, null, null, 700)
      ],
      "2026-06-19": [
        product(1, "B0PRICE001", "Acme Ice Maker", "Acme", 180, "Save $20", "Limited Time Deal", 640),
        product(2, "B0NEW00001", "New Mini Ice Maker", "NewBrand", 99, null, null, 42),
        product(3, "B0STEADY01", "Steady Ice Maker", "Steady", 199, null, null, 500)
      ],
      "2026-06-22": [
        product(1, "B0PRICE001", "Acme Ice Maker", "Acme", 178, "Save $20", "Limited Time Deal", 650),
        product(2, "B0STEADY01", "Steady Ice Maker", "Steady", 199, null, null, 510),
        product(3, "B0OLD00001", "Old Ice Maker", "Old", 185, null, null, 705)
      ]
    });

    await runCategoryCollectionForMonitor(store, category.id, "2026-06-18", { collector });
    await runCategoryCollectionForMonitor(store, category.id, "2026-06-19", { collector });

    const dueTypes = store.listReviewDueEvents("2026-06-22").map((event) => event.eventType);
    expect(dueTypes).toEqual(expect.arrayContaining(["PRICE_DROP", "NEW_TOP20_ENTRY", "NEW_PRODUCT_BREAKOUT"]));

    const readCollectionSnapshots = vi.spyOn(store, "getCategoryCollectionSnapshots");
    const readPreviousSnapshots = vi.spyOn(store, "getPreviousCategorySnapshots");
    const listSnapshots = vi.spyOn(store, "listCategorySnapshots");
    const readBrands = vi.spyOn(store, "listBrandMatrix");
    await runCategoryCollectionForMonitor(store, category.id, "2026-06-22", { collector });
    expect(readCollectionSnapshots).toHaveBeenCalledExactlyOnceWith(category.id, "2026-06-22", category.orgId);
    expect(readPreviousSnapshots).toHaveBeenCalledExactlyOnceWith(category.id, "2026-06-22", category.orgId);
    expect(listSnapshots).not.toHaveBeenCalled();
    expect(readBrands).toHaveBeenCalledExactlyOnceWith({ categoryId: category.id, orgId: category.orgId, date: "2026-06-22" });

    const priceDrop = store.listInsightEvents({ date: "2026-06-19", asin: "B0PRICE001", eventType: "PRICE_DROP" })[0];
    const newEntry = store.listInsightEvents({ date: "2026-06-19", asin: "B0NEW00001", eventType: "NEW_TOP20_ENTRY" })[0];
    const breakout = store.listInsightEvents({ date: "2026-06-19", asin: "B0NEW00001", eventType: "NEW_PRODUCT_BREAKOUT" })[0];

    expect(priceDrop).toMatchObject({
      status: "REVIEWED",
      reviewResult: "CONFIRMED"
    });
    expect(priceDrop?.userNote).toContain("自动复盘 2026-06-22");
    expect(newEntry).toMatchObject({
      status: "REVIEWED",
      reviewResult: "FAILED"
    });
    expect(breakout).toMatchObject({
      status: "REVIEW_PENDING",
      reviewDueDate: "2026-06-26",
      reviewResult: "FAILED"
    });
    expect(evaluateDueInsightEventReviews(store, "2026-06-22")).toEqual([]);
  });

  it("filters review candidates by organization and category when provided", () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const otherOrg = store.createOrganization({ name: "Other review organization" });
    const base = sampleRouteLikeEvent();
    const eventA = { ...base, id: "2026-06-19|cat:1|asin:A|NEW_TOP50_ENTRY", categoryId: 1, asin: "A", brand: null };
    const eventB = { ...base, id: "2026-06-19|cat:2|asin:B|NEW_TOP50_ENTRY", categoryId: 2, asin: "B", brand: null };
    store.upsertInsightEvent(eventA);
    store.upsertInsightEvent(eventB);
    const foreignEvent = store.upsertInsightEvent({ ...eventA, orgId: otherOrg.id });

    const reviewed = evaluateDueInsightEventReviews(store, "2026-06-22", { orgId: 1, categoryId: 1 });
    expect(reviewed).toHaveLength(1);
    expect(reviewed[0]).toMatchObject({ categoryId: 1 });
    expect(store.getInsightEvent(eventA.id)?.status).not.toBe("TODO");
    expect(store.getInsightEvent(eventB.id)?.status).toBe("TODO");
    expect(store.getInsightEvent(foreignEvent.id, otherOrg.id)?.status).toBe("TODO");
  });

  // evaluateMissingAsin:DROPPED_FROM_TOP100 缺席 → CONFIRMED,正事件缺席 → FAILED
  it("evaluateInsightEventReview distinguishes CONFIRMED (drop) vs FAILED (positive) when ASIN is missing", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    store.createCategoryMonitor({ name: "Ice Makers", marketplace: "amazon.com", categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs", crawlTopN: 100 });
    // 插入一个 category snapshot 让 evaluator 进入 evaluateAsinEvent 分支;
    // 但 ASIN 不在快照里 → 走 evaluateMissingAsin(drop→CONFIRMED / positive→FAILED)
    store.insertCategorySnapshots([{
      categoryId: 1,
      categoryName: "Ice Makers",
      marketplace: "amazon.com",
      snapshotDate: "2026-06-22",
      rank: 1,
      asin: "PRESENTE",
      title: "Some other product",
      brand: "Other",
      imageUrl: null,
      productUrl: null,
      currentPrice: 100,
      originalPrice: null,
      couponText: null,
      couponValue: null,
      couponRate: null,
      finalEstimatedPrice: null,
      currency: "$",
      rating: null,
      reviewCount: 200,
      iceType: null,
      isPrime: true,
      dealBadge: null,
      bsrRank: null,
      bsrCategory: null
    }]);
    const base = sampleRouteLikeEvent();

    // DROPPED_FROM_TOP100 + ASIN 缺席 → CONFIRMED
    const droppedEvent = {
      ...base,
      id: "2026-06-19|cat:1|asin:GONE|DROPPED_FROM_TOP100",
      eventType: "DROPPED_FROM_TOP100" as const,
      asin: "GONE",
      brand: null,
      eventLevel: "P1" as const
    };
    store.upsertInsightEvent(droppedEvent);
    const reviewedDropped = evaluateDueInsightEventReviews(store, "2026-06-22");
    expect(reviewedDropped[0]).toMatchObject({ reviewResult: "CONFIRMED" });

    // NEW_TOP20_ENTRY + ASIN 缺席 → FAILED
    const newTop20 = {
      ...base,
      id: "2026-06-19|cat:1|asin:GONE2|NEW_TOP20_ENTRY",
      eventType: "NEW_TOP20_ENTRY" as const,
      asin: "GONE2",
      brand: null
    };
    store.upsertInsightEvent(newTop20);
    const reviewedNew = evaluateDueInsightEventReviews(store, "2026-06-22");
    expect(reviewedNew[0]).toMatchObject({ reviewResult: "FAILED" });
  });

  // evaluateDropAsinEvent 4 个 REVERTED 分支 + CONFIRMED + CONTINUING
  it("evaluateDropAsinEvent covers all 6 decision paths", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    store.createCategoryMonitor({ name: "Ice", marketplace: "amazon.com", categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs", crawlTopN: 100 });
    store.insertCategorySnapshots([{
      categoryId: 1, categoryName: "Ice", marketplace: "amazon.com",
      snapshotDate: "2026-06-22", rank: 30, asin: "DROPPED", title: "x", brand: "b",
      imageUrl: null, productUrl: null,
      currentPrice: 100, originalPrice: null,
      couponText: "Save $5", couponValue: null, couponRate: null,
      finalEstimatedPrice: null, currency: "$", rating: null, reviewCount: 200,
      iceType: null, isPrime: true, dealBadge: "Lightning Deal", bsrRank: null, bsrCategory: null
    }]);
    const base = sampleRouteLikeEvent();

    // 路径 1: DROPPED_FROM_TOP100 + 仍然缺席 → REVERTED (实际走 evaluateMissingAsin 之外的 asin 分支)
    // 重新插入 snapshot 包含该 ASIN
    store.insertCategorySnapshots([{
      categoryId: 1, categoryName: "Ice", marketplace: "amazon.com",
      snapshotDate: "2026-06-22", rank: 80, asin: "RETURNS", title: "x", brand: "b",
      imageUrl: null, productUrl: null,
      currentPrice: 100, originalPrice: null,
      couponText: null, couponValue: null, couponRate: null,
      finalEstimatedPrice: null, currency: "$", rating: null, reviewCount: 200,
      iceType: null, isPrime: true, dealBadge: null, bsrRank: null, bsrCategory: null
    }]);
    const droppedEvent = { ...base, id: "2026-06-19|cat:1|asin:RETURNS|DROPPED_FROM_TOP100", eventType: "DROPPED_FROM_TOP100" as const, asin: "RETURNS", brand: null, eventLevel: "P1" as const };
    store.upsertInsightEvent(droppedEvent);
    expect(evaluateDueInsightEventReviews(store, "2026-06-22")[0]).toMatchObject({ reviewResult: "REVERTED" });

    // 路径 2: COUPON_REMOVED + snapshot 仍有 coupon → REVERTED
    store.insertCategorySnapshots([{
      categoryId: 1, categoryName: "Ice", marketplace: "amazon.com",
      snapshotDate: "2026-06-22", rank: 30, asin: "COUPON_BACK", title: "x", brand: "b",
      imageUrl: null, productUrl: null,
      currentPrice: 100, originalPrice: null,
      couponText: "Save $5", couponValue: null, couponRate: null,
      finalEstimatedPrice: null, currency: "$", rating: null, reviewCount: 200,
      iceType: null, isPrime: true, dealBadge: null, bsrRank: null, bsrCategory: null
    }]);
    const couponRemovedEvent = { ...base, id: "2026-06-19|cat:1|asin:COUPON_BACK|COUPON_REMOVED", eventType: "COUPON_REMOVED" as const, asin: "COUPON_BACK", brand: null };
    store.upsertInsightEvent(couponRemovedEvent);
    expect(evaluateDueInsightEventReviews(store, "2026-06-22")[0]).toMatchObject({ reviewResult: "REVERTED" });

    // 路径 3: DEAL_REMOVED + snapshot 仍有 deal → REVERTED
    const dealRemovedEvent = { ...base, id: "2026-06-19|cat:1|asin:DROPPED|DEAL_REMOVED", eventType: "DEAL_REMOVED" as const, asin: "DROPPED", brand: null };
    store.upsertInsightEvent(dealRemovedEvent);
    expect(evaluateDueInsightEventReviews(store, "2026-06-22")[0]).toMatchObject({ reviewResult: "REVERTED" });

    // 路径 4: RANK_DROP + 排名恢复到 previousRank → REVERTED
    store.insertCategorySnapshots([{
      categoryId: 1, categoryName: "Ice", marketplace: "amazon.com",
      snapshotDate: "2026-06-22", rank: 25, asin: "RECOVERED", title: "x", brand: "b",
      imageUrl: null, productUrl: null,
      currentPrice: 100, originalPrice: null,
      couponText: null, couponValue: null, couponRate: null,
      finalEstimatedPrice: null, currency: "$", rating: null, reviewCount: 200,
      iceType: null, isPrime: true, dealBadge: null, bsrRank: null, bsrCategory: null
    }]);
    const rankRecovered = {
      ...base,
      id: "2026-06-19|cat:1|asin:RECOVERED|RANK_DROP",
      eventType: "RANK_DROP" as const,
      asin: "RECOVERED",
      brand: null,
      evidence: { ...base.evidence, previousRank: 25, currentRank: 80 }
    };
    store.upsertInsightEvent(rankRecovered);
    expect(evaluateDueInsightEventReviews(store, "2026-06-22")[0]).toMatchObject({ reviewResult: "REVERTED" });

    // 路径 5: RANK_DROP + 排名比 event 时还差 → CONFIRMED
    store.insertCategorySnapshots([{
      categoryId: 1, categoryName: "Ice", marketplace: "amazon.com",
      snapshotDate: "2026-06-22", rank: 90, asin: "STILL_DOWN", title: "x", brand: "b",
      imageUrl: null, productUrl: null,
      currentPrice: 100, originalPrice: null,
      couponText: null, couponValue: null, couponRate: null,
      finalEstimatedPrice: null, currency: "$", rating: null, reviewCount: 200,
      iceType: null, isPrime: true, dealBadge: null, bsrRank: null, bsrCategory: null
    }]);
    const rankStillDown = {
      ...base,
      id: "2026-06-19|cat:1|asin:STILL_DOWN|RANK_DROP",
      eventType: "RANK_DROP" as const,
      asin: "STILL_DOWN",
      brand: null,
      evidence: { ...base.evidence, previousRank: 30, currentRank: 80 }
    };
    store.upsertInsightEvent(rankStillDown);
    expect(evaluateDueInsightEventReviews(store, "2026-06-22")[0]).toMatchObject({ reviewResult: "CONFIRMED" });
  });
  it("reviews merchandising events against the current detail-page evidence", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const category = store.createCategoryMonitor({
        name: "Ice Makers",
        marketplace: "amazon.com",
        categoryUrl: "https://www.amazon.com/Best-Sellers-Ice-Makers/zgbs",
        crawlTopN: 2
      });
      const date = "2026-07-02";
      store.insertCategorySnapshots(decorateBestsellerSnapshots({
        categoryId: category.id,
        categoryName: category.name,
        marketplace: category.marketplace,
        snapshotDate: date,
        products: [
          { ...product(1, "B0CONTINUE", "Continuing Ice Maker", "Acme", 100, null, null, 300), cardBadge: "Amazon's Choice", ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 }, boughtInPastMonth: 5000, detailCollectedAt: "2026-07-02T10:00:00.000Z" },
          { ...product(2, "B0REVERTED", "Reverted Ice Maker", "Acme", 100, null, null, 300), cardBadge: null, ratingDistribution: { fiveStar: 90, fourStar: 6, threeStar: 2, twoStar: 1, oneStar: 1 }, boughtInPastMonth: 1000, detailCollectedAt: "2026-07-02T10:00:00.000Z" },
          { ...product(3, "B0ASSETUP", "Asset Upgrade Ice Maker", "Acme", 100, null, null, 300), hasAplusContent: true, hasVideo: false, hasBrandStory: false, detailCollectedAt: "2026-07-02T10:00:00.000Z" },
          { ...product(4, "B0ASSETOFF", "Assets Gone Ice Maker", "Acme", 100, null, null, 300), hasAplusContent: false, hasVideo: false, hasBrandStory: false, detailCollectedAt: "2026-07-02T10:00:00.000Z" }
        ]
      }));
      const base = sampleRouteLikeEvent();
      const add = (asin: string, eventType: InsightEventInput["eventType"], evidence: InsightEventInput["evidence"]) =>
        store.upsertInsightEvent({
          ...base,
          id: `${date}|cat:${category.id}|${asin}|${eventType}`,
          eventDate: "2026-07-01",
          asin,
          categoryId: category.id,
          eventType,
          reviewDueDate: "2026-07-01",
          evidence: { ...base.evidence, ...evidence }
        });
      add("B0CONTINUE", "BADGE_CHANGED", { badgeBefore: null, badgeAfter: "Amazon's Choice" });
      add("B0REVERTED", "BADGE_CHANGED", { badgeBefore: null, badgeAfter: "Amazon's Choice" });
      add("B0CONTINUE", "RATING_STRUCTURE_SHIFT", { fiveStarShareBefore: 90, fiveStarShareAfter: 70 });
      add("B0REVERTED", "RATING_STRUCTURE_SHIFT", { fiveStarShareBefore: 90, fiveStarShareAfter: 70 });
      add("B0CONTINUE", "PURCHASE_SURGE", { boughtInPastMonthBefore: 1000, boughtInPastMonthAfter: 5000 });
      add("B0REVERTED", "PURCHASE_SURGE", { boughtInPastMonthBefore: 1000, boughtInPastMonthAfter: 5000 });
      add("B0ASSETUP", "LISTING_ASSET_UPGRADE", {});
      add("B0ASSETOFF", "LISTING_ASSET_UPGRADE", {});

      const reviewed = new Map(
        evaluateDueInsightEventReviews(store, date).map((event) => [`${event.asin}:${event.eventType}`, event.reviewResult])
      );

      expect(reviewed.get("B0CONTINUE:BADGE_CHANGED")).toBe("CONTINUING");
      expect(reviewed.get("B0REVERTED:BADGE_CHANGED")).toBe("REVERTED");
      expect(reviewed.get("B0CONTINUE:RATING_STRUCTURE_SHIFT")).toBe("CONTINUING");
      expect(reviewed.get("B0REVERTED:RATING_STRUCTURE_SHIFT")).toBe("REVERTED");
      expect(reviewed.get("B0CONTINUE:PURCHASE_SURGE")).toBe("CONTINUING");
      expect(reviewed.get("B0REVERTED:PURCHASE_SURGE")).toBe("REVERTED");
      expect(reviewed.get("B0ASSETUP:LISTING_ASSET_UPGRADE")).toBe("CONTINUING");
      expect(reviewed.get("B0ASSETOFF:LISTING_ASSET_UPGRADE")).toBe("REVERTED");
    } finally {
      db.close();
    }
  });
});

function sampleRouteLikeEvent(): InsightEventInput {
  return {
    id: "2026-06-19|cat:1|asin:A|NEW_TOP50_ENTRY",
    eventDate: "2026-06-19",
    asin: "A",
    brand: null,
    categoryId: 1,
    keywordId: null,
    eventType: "NEW_TOP50_ENTRY",
    eventLevel: "P1",
    eventTitle: "test event",
    eventSummary: "test",
    attributionTags: ["ORGANIC_STRENGTH"],
    evidence: {
      marketplace: "amazon.com",
      categoryName: "Ice Makers",
      currentRank: 40,
      previousRank: null,
      evidenceItems: []
    },
    scoreTotal: 60,
    scoreLevel: "B",
    scoreBreakdown: {
      rankingScore: 20, productScore: 0, promoScore: 0, brandScore: 0, riskScore: 0,
      reasons: []
    },
    suggestedAction: "observe",
    status: "TODO",
    reviewDueDate: "2026-06-22",
    reviewResult: null,
    userNote: null
  };
}

function product(
  rank: number,
  asin: string,
  title: string,
  brand: string,
  currentPrice: number,
  couponText: string | null,
  dealBadge: string | null,
  reviewCount: number
): BestSellerProductInput {
  return {
    rank,
    asin,
    title,
    brand,
    imageUrl: `https://example.com/${asin}.jpg`,
    productUrl: `https://www.amazon.com/dp/${asin}`,
    currentPrice,
    originalPrice: null,
    couponText,
    currency: "$",
    rating: 4.5,
    reviewCount,
    isPrime: true,
    dealBadge,
    bsrRank: rank,
    bsrCategory: "Ice Makers"
  };
}
