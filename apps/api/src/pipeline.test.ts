import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BestSellerProductInput, SerpProductInput } from "@amazon-monitor/shared";
import type { AmazonSearchCollector, CollectedSearchPage } from "./amazon-collector.js";
import { AmazonThrottleError } from "./amazon/page-guards.js";
import { MarketplaceRedirectError } from "./amazon/marketplace-fidelity.js";
import { ProxyPool, ProxyPoolExhaustedError } from "./amazon/proxy-pool.js";
import { runCategoryCollectionForAll, runCategoryCollectionForMonitor, type AmazonBestSellerCollector } from "./category-pipeline.js";
import { getCollectionBreakerStates, resetCollectionBreakers } from "./collect-breaker.js";
import { generateKeywordSnapshotDiffEvents } from "./insights/keyword-snapshot-diff-generator.js";
import { runCollectionForAll, runCollectionForKeyword } from "./pipeline.js";
import { createStore, initSchema } from "./store.js";
import { extractTaskLogTelemetry } from "./store/operational-store.js";

function resetPipelineEnvAndBreakers(): void {
  resetCollectionBreakers();
  ProxyPool.resetInstance();
  delete process.env.AMAZON_COLLECT_PROXIES;
  delete process.env.AMAZON_COLLECT_PROXY_API;
  delete process.env.AMAZON_COLLECT_BREAKER_THRESHOLD;
  delete process.env.AMAZON_COLLECT_BREAKER_PAUSE_MS;
  delete process.env.AMAZON_COLLECT_BLOCKED_COOLDOWN_MS;
  delete process.env.AMAZON_COLLECT_PROXY_COOLDOWN_MS;
  delete process.env.AMAZON_COLLECT_KEYWORD_CONCURRENCY;
  delete process.env.AMAZON_COLLECT_CATEGORY_CONCURRENCY;
}

beforeEach(resetPipelineEnvAndBreakers);
afterEach(resetPipelineEnvAndBreakers);

class ControlledAmazonSearchCollector implements AmazonSearchCollector {
  constructor(private readonly productsByDate: Record<string, SerpProductInput[]>) {}

  async collect(_keyword: Parameters<AmazonSearchCollector["collect"]>[0], date: string): Promise<CollectedSearchPage[]> {
    return [
      {
        pageNo: 1,
        products: this.productsByDate[date] ?? [],
        url: "https://www.amazon.com/s?k=cordless+leaf+blower&page=1"
      }
    ];
  }
}

class ControlledBestSellerCollector implements AmazonBestSellerCollector {
  constructor(private readonly productsByDate: Record<string, BestSellerProductInput[]>) {}

  async collect(_category: Parameters<AmazonBestSellerCollector["collect"]>[0], date: string) {
    return [{ pageNo: 1, products: this.productsByDate[date] ?? [], url: "https://www.amazon.com/gp/bestsellers/appliances" }];
  }
}

describe("collection pipeline", () => {
  it("persists real collector output into snapshots, competitors, alerts, task logs, and reports", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({
      keyword: "cordless leaf blower",
      marketplace: "amazon.com",
      zipCode: "97201",
      language: "en_US",
      categoryTag: "yard tools",
      crawlPages: 1,
      status: "enabled"
    });
    const collector = new ControlledAmazonSearchCollector({
      "2026-05-16": [
        product("B0ACME600F", "Acme Cordless Leaf Blower", 109.99, null, false),
        product("B0BREEZE42", "BreezePro Battery Leaf Blower", 79.99, null, false)
      ],
      "2026-05-17": [
        product("B0ACME600F", "Acme Cordless Leaf Blower", 99.99, "Save $10 with coupon", true),
        product("B0VOLTMAX9", "VoltMax Compact Blower", 49.99, null, false)
      ]
    });

    const readHistoryLows = vi.spyOn(store, "getHistoryLowestPrices");
    await runCollectionForKeyword(store, keyword.id, "2026-05-16", { collector });
    const result = await runCollectionForKeyword(store, keyword.id, "2026-05-17", { collector });

    expect(result.status).toBe("success");
    expect(readHistoryLows.mock.calls).toEqual([[["B0ACME600F"], keyword.orgId]]);
    expect(result.successCount).toBe(2);
    const snapshots = store.listSnapshots({ date: "2026-05-17", keywordId: keyword.id });
    expect(snapshots).toHaveLength(2);
    expect(snapshots[0].bsrRank).toBe(12);
    expect(snapshots[0]).toMatchObject({ dataSource: "collector", syncStatus: "success" });
    expect(snapshots[0].lastSyncedAt).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
    expect(snapshots[0].bestsellerRanks[0]).toMatchObject({ rank: 12, category: "Leaf Blowers" });
    expect(snapshots[0].iceType).toBe("unknown");
    expect(snapshots[1].iceType).toBe("bullet");
    const bsrHistory = store.listBsrRankHistory({ date: "2026-05-17", sourceType: "keyword_detail", sourceId: keyword.id });
    expect(bsrHistory).toHaveLength(1);
    expect(bsrHistory[0]).toMatchObject({
      asin: "B0ACME600F",
      category: "Leaf Blowers",
      rank: 12,
      parentRank: 12,
      isSpecificRank: true
    });
    expect(store.listBsrRankChanges({ date: "2026-05-17", sourceType: "keyword_detail", sourceId: keyword.id })[0]).toMatchObject({
      asin: "B0ACME600F",
      changeType: "unchanged",
      currentRank: 12,
      previousRank: 12
    });
    db.exec("DELETE FROM amazon_bsr_rank_history");
    initSchema(db);
    expect(store.listBsrRankHistory({ date: "2026-05-17", sourceType: "keyword_detail", sourceId: keyword.id })).toHaveLength(1);
    expect(store.listCompetitors()).toHaveLength(3);
    expect(store.listCompetitors({ keywordId: keyword.id })).toHaveLength(3);
    expect(store.listCompetitorFolders()[0]).toMatchObject({
      keywordId: keyword.id,
      keyword: "cordless leaf blower",
      competitorCount: 3
    });
    expect(store.getProductLink("B0ACME600F", keyword.id)?.url).toContain("/dp/B0ACME600F");
    expect(store.listCompetitors({ keywordId: keyword.id }).find((item) => item.asin === "B0ACME600F")).toMatchObject({
      latestBsrRank: 12,
      appearKeywordCount: 1,
      couponText: "Save $10 with coupon",
      dealBadge: null
    });
    const alerts = store.listAlerts({ date: "2026-05-17" });
    expect(alerts.map((alert) => alert.alertType)).toEqual(
      expect.arrayContaining(["significant_price_drop", "new_coupon", "new_sponsored", "new_asin_entered", "dropped_from_results"])
    );
    expect(alerts.find((alert) => alert.alertType === "historical_low")).toMatchObject({
      asin: "B0ACME600F", oldValue: "109.99", newValue: "99.99"
    });
    expect(store.listTaskLogs()).toHaveLength(2);
    expect(store.getDailyReport("2026-05-17", "cordless leaf blower")).toContain("Amazon 关键词竞品监控日报");
    expect(store.getDashboardSummary("2026-05-17").activeKeywordCount).toBe(1);
  });

  it("reruns a renamed keyword without writing drops for its old search term", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const keyword = store.createKeyword({ keyword: "old ice maker", marketplace: "amazon.com" });
      const previousDate = "2026-05-16";
      const date = "2026-05-17";
      const item = product("B0RENAMED1", "Ice Maker", 120, null, false);
      const collector = new ControlledAmazonSearchCollector({
        [previousDate]: [item],
        [date]: [{ ...item, currentPrice: 90, rating: 4.1 }]
      });

      expect(await runCollectionForKeyword(store, keyword.id, previousDate, { collector })).toMatchObject({ status: "success" });
      store.updateKeyword(keyword.id, { keyword: "new ice maker" });
      expect(await runCollectionForKeyword(store, keyword.id, date, { collector })).toMatchObject({ status: "success" });
      expect(await runCollectionForKeyword(store, keyword.id, date, { collector })).toMatchObject({ status: "success" });

      expect(store.listDailyChanges({ date })).toMatchObject([{ keyword: "new ice maker", changeType: "new_competitor" }]);
      expect(store.listAlerts({ date })).toMatchObject([{ keyword: "new ice maker", alertType: "new_asin_entered" }]);
      expect(store.listSnapshots({ keywordId: keyword.id, date: previousDate })).toMatchObject([{ keyword: "old ice maker" }]);
      expect(store.listInsightEvents({ date, asin: item.asin, eventType: "RATING_DROP" })).toMatchObject([{ keywordId: keyword.id }]);
    } finally {
      db.close();
    }
  });

  it("replaces same-day changes and alerts only for the rerun organization and keyword", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const keyword = store.createKeyword({
        keyword: "ice maker", marketplace: "amazon.com", crawlPages: 1, status: "enabled"
      });
      const otherOrg = store.createOrganization({ name: "Other collection organization" });
      const date = "2026-05-17";
      const previousDate = "2026-05-16";
      const existing = product("B0REPLAY01", "Ice Maker", 120, null, false);
      const collector = new ControlledAmazonSearchCollector({
        [previousDate]: [existing],
        [date]: [{ ...existing, currentPrice: 90 }]
      });
      expect(await runCollectionForKeyword(store, keyword.id, previousDate, { collector })).toMatchObject({ status: "success" });
      expect(await runCollectionForKeyword(store, keyword.id, date, { collector })).toMatchObject({ status: "success" });

      const read = (filter: { orgId: number; keyword: string; date: string }) => ({
        alerts: store.listAlerts(filter), changes: store.listDailyChanges(filter)
      });
      const target = { orgId: keyword.orgId, keyword: keyword.keyword, date };
      const original = read(target);
      expect(original.alerts.length).toBeGreaterThan(0);
      expect(original.changes.length).toBeGreaterThan(0);
      const unrelated = [
        { ...target, orgId: otherOrg.id },
        { ...target, keyword: "portable ice maker" },
        { ...target, date: "2026-05-18" }
      ];
      for (const scope of unrelated) {
        store.insertAlerts(original.alerts.map((alert) => ({ ...alert, keyword: scope.keyword, alertDate: scope.date })), scope.orgId);
        store.insertDailyChanges(original.changes.map((change) => ({ ...change, keyword: scope.keyword, snapshotDate: scope.date })), scope.orgId);
      }
      const preserved = unrelated.map(read);

      const rerun = new ControlledAmazonSearchCollector({ [date]: [existing] });
      const readHistoryLows = vi.spyOn(store, "getHistoryLowestPrices");
      expect(await runCollectionForKeyword(store, keyword.id, date, { collector: rerun })).toMatchObject({ status: "success" });
      expect(readHistoryLows).not.toHaveBeenCalled();
      expect(read(target)).toEqual({ alerts: [], changes: [] });
      expect(unrelated.map(read)).toEqual(preserved);
    } finally {
      db.close();
    }
  });

  it("keeps alert triage status when the same issue is regenerated by a same-day rerun", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const keyword = store.createKeyword({
        keyword: "triage ice maker", marketplace: "amazon.com", crawlPages: 1, status: "enabled"
      });
      const date = "2026-05-17";
      const existing = product("B0TRIAGE01", "Triage Ice Maker", 120, null, false);
      const collector = new ControlledAmazonSearchCollector({ [date]: [existing] });

      expect(await runCollectionForKeyword(store, keyword.id, date, { collector })).toMatchObject({ status: "success" });
      const original = store.listAlerts({ date, keyword: keyword.keyword });
      expect(original).toHaveLength(1);
      expect(original[0]).toMatchObject({ alertType: "new_asin_entered", status: "pending" });
      expect(store.updateAlertStatus(original[0].id!, "followed", keyword.orgId)).toMatchObject({ status: "followed" });

      expect(await runCollectionForKeyword(store, keyword.id, date, { collector })).toMatchObject({ status: "success" });

      const regenerated = store.listAlerts({ date, keyword: keyword.keyword });
      expect(regenerated).toHaveLength(1);
      expect(regenerated[0]).toMatchObject({ alertType: "new_asin_entered", status: "followed" });
    } finally {
      db.close();
    }
  });

  it("records a failed task log when the real collector cannot return product cards", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({
      keyword: "cordless leaf blower",
      marketplace: "amazon.com",
      crawlPages: 1,
      status: "enabled"
    });
    const collector = new ControlledAmazonSearchCollector({ "2026-05-17": [] });

    const result = await runCollectionForKeyword(store, keyword.id, "2026-05-17", { collector });

    expect(result.status).toBe("failed");
    expect(result.errorMessage).toContain("No Amazon search cards collected");
    expect(store.listSnapshots({ date: "2026-05-17" })).toHaveLength(0);
    expect(store.listTaskLogs()[0].status).toBe("failed");
  });

  it("passes the explicit force-refresh intent to the search collector", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({ keyword: "ice maker", marketplace: "amazon.com", crawlPages: 1, status: "enabled" });
    let receivedForceRefresh: boolean | undefined;
    const collector: AmazonSearchCollector = {
      async collect(_keyword, _date, options) {
        receivedForceRefresh = options?.forceRefresh;
        return [{ pageNo: 1, products: [product("B0FORCEPIPE1", "Force Refresh Ice Maker", 59.99, null, false)], url: "https://example.com/search" }];
      }
    };

    await runCollectionForKeyword(store, keyword.id, "2026-05-17", { collector, forceRefresh: true });

    expect(receivedForceRefresh).toBe(true);
    db.close();
  });

  it("creates idempotent Listing and rating evidence for keyword-only competitors", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({
      keyword: "countertop ice maker",
      marketplace: "amazon.com",
      crawlPages: 1,
      status: "enabled"
    });
    const before = {
      ...product("B0KEYONLY1", "Acme Countertop Ice Maker", 109.99, null, false),
      imageUrl: "https://images.example.com/B0KEYONLY1-old.jpg?size=500",
      rating: 4.7
    };
    const after = {
      ...product("B0KEYONLY1", "Acme Pro Countertop Ice Maker", 109.99, null, false),
      imageUrl: "https://images.example.com/B0KEYONLY1-new.jpg?size=500",
      rating: 4.4
    };
    const collector = new ControlledAmazonSearchCollector({
      "2026-05-16": [before],
      "2026-05-17": [after, product("B0KEYNEW01", "New Ice Maker", 119.99, null, false)]
    });

    const readCompetitors = vi.spyOn(store, "listCompetitors");
    const readWatchStates = vi.spyOn(store, "listAsinWatchStates");
    await runCollectionForKeyword(store, keyword.id, "2026-05-16", { collector });
    expect(readCompetitors).not.toHaveBeenCalled();
    expect(readWatchStates).not.toHaveBeenCalled();
    await runCollectionForKeyword(store, keyword.id, "2026-05-17", { collector });
    await runCollectionForKeyword(store, keyword.id, "2026-05-17", { collector });
    expect(readCompetitors.mock.calls).toEqual([[{ orgId: keyword.orgId, asins: [before.asin] }], [{ orgId: keyword.orgId, asins: [before.asin] }]]);
    expect(readWatchStates.mock.calls).toEqual([[keyword.orgId, [before.asin]], [keyword.orgId, [before.asin]]]);

    const listingEvents = store.listInsightEvents({
      orgId: keyword.orgId,
      date: "2026-05-17",
      asin: "B0KEYONLY1",
      eventType: "LISTING_CHANGED"
    });
    const ratingEvents = store.listInsightEvents({
      orgId: keyword.orgId,
      date: "2026-05-17",
      asin: "B0KEYONLY1",
      eventType: "RATING_DROP"
    });

    expect(listingEvents).toHaveLength(1);
    expect(listingEvents[0]).toMatchObject({ keywordId: keyword.id, categoryId: null });
    expect(listingEvents[0].evidence).toMatchObject({
      keyword: "countertop ice maker",
      titleBefore: "Acme Countertop Ice Maker",
      titleAfter: "Acme Pro Countertop Ice Maker",
      imageUrlBefore: "https://images.example.com/B0KEYONLY1-old.jpg?size=500",
      imageUrlAfter: "https://images.example.com/B0KEYONLY1-new.jpg?size=500",
      listingChangedFields: ["title", "mainImage"]
    });
    expect(ratingEvents).toHaveLength(1);
    expect(ratingEvents[0]).toMatchObject({ keywordId: keyword.id, categoryId: null });
    expect(ratingEvents[0].evidence).toMatchObject({ ratingBefore: 4.7, ratingAfter: 4.4, ratingChange: -0.3 });

    db.close();
  });

  it("deduplicates snapshot changes when keyword and category collectors see the same ASIN", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({ keyword: "countertop ice maker", marketplace: "amazon.com", crawlPages: 1, status: "enabled" });
    const category = store.createCategoryMonitor({
      name: "Ice Makers",
      marketplace: "amazon.com",
      categoryUrl: "https://www.amazon.com/gp/bestsellers/appliances",
      crawlTopN: 1,
      status: "enabled"
    });
    const keywordCollector = new ControlledAmazonSearchCollector({
      "2026-05-16": [{ ...product("B0CROSS001", "Acme Ice Maker", 109.99, null, false), rating: 4.7 }],
      "2026-05-17": [{ ...product("B0CROSS001", "Acme Pro Ice Maker", 109.99, null, false), rating: 4.4 }]
    });
    const categoryCollector = new ControlledBestSellerCollector({
      "2026-05-16": [categoryProduct("B0CROSS001", "Acme Ice Maker", 4.7)],
      "2026-05-17": [{ ...categoryProduct("B0CROSS001", "Acme Pro Ice Maker", 4.4), reviewCount: 3000 }]
    });

    await runCollectionForKeyword(store, keyword.id, "2026-05-16", { collector: keywordCollector });
    await runCategoryCollectionForMonitor(store, category.id, "2026-05-16", { collector: categoryCollector });
    const findMatches = vi.spyOn(store, "findSnapshotDiffEventCandidates");
    await runCollectionForKeyword(store, keyword.id, "2026-05-17", { collector: keywordCollector });
    const readPrevious = vi.spyOn(store, "getPreviousCategorySnapshots");
    const readCollection = vi.spyOn(store, "getCategoryCollectionSnapshots");
    const readRankChanges = vi.spyOn(store, "listBsrRankChanges");
    const writePriceHistory = vi.spyOn(store, "replaceProductPriceHistoryForDate");
    await runCategoryCollectionForMonitor(store, category.id, "2026-05-17", { collector: categoryCollector });

    expect(readRankChanges).toHaveBeenCalledTimes(1);
    expect(readPrevious).toHaveBeenCalledTimes(1);
    expect(readCollection).toHaveBeenCalledTimes(1);
    expect(readPrevious.mock.results[0].value).toMatchObject([{ reviewCount: 500 }]);
    expect(readCollection.mock.results[0].value.previousSnapshots).toMatchObject([{ reviewCount: null }]);
    expect(writePriceHistory.mock.calls[0][3]).toBe(readCollection.mock.results[0].value.previousSnapshots);
    expect(store.listProductPriceHistory({ categoryId: category.id, date: "2026-05-17" }))
      .toMatchObject([{ previousReviewCount: null, reviewCountChange: null }]);
    const events = store.listInsightEvents({ orgId: keyword.orgId, date: "2026-05-17", asin: "B0CROSS001", limit: 100 });
    expect(events.filter((event) => event.eventType === "LISTING_CHANGED")).toHaveLength(1);
    expect(events.filter((event) => event.eventType === "RATING_DROP")).toHaveLength(1);
    expect(events.find((event) => event.eventType === "LISTING_CHANGED")).toMatchObject({
      categoryId: category.id,
      keywordId: null
    });
    await runCollectionForKeyword(store, keyword.id, "2026-05-17", { collector: keywordCollector });
    expect(findMatches.mock.calls).toEqual([
      [keyword.orgId, "2026-05-17", ["B0CROSS001"], ["RATING_DROP", "LISTING_CHANGED"]],
      [keyword.orgId, "2026-05-17", ["B0CROSS001"]],
      [keyword.orgId, "2026-05-17", ["B0CROSS001"], ["RATING_DROP", "LISTING_CHANGED"]]
    ]);
    const rerun = store.listInsightEvents({ orgId: keyword.orgId, date: "2026-05-17", asin: "B0CROSS001", eventType: "LISTING_CHANGED" });
    expect(rerun).toHaveLength(1);
    expect(rerun[0]).toMatchObject({ id: events.find((event) => event.eventType === "LISTING_CHANGED")?.id, categoryId: category.id });

    db.close();
  });

  it("replaces same-day category facts and clears quality left by a former name", async () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const date = "2026-05-17";
      const category = store.createCategoryMonitor({
        name: "Original category", marketplace: "amazon.com", crawlTopN: 1,
        categoryUrl: "https://www.amazon.com/gp/bestsellers/appliances"
      });
      const first = new ControlledBestSellerCollector({ [date]: [categoryProduct("B0CATOLD01", "Acme Original", 4.5)] });
      expect(await runCategoryCollectionForMonitor(store, category.id, date, { collector: first })).toMatchObject({ status: "success" });

      store.updateCategoryMonitor(category.id, { name: "Renamed category" }, category.orgId);
      const product = { ...categoryProduct("B0CATNEW01", "New Brand Appliance", 4.6), brand: "New Brand" };
      const refreshed = new ControlledBestSellerCollector({ [date]: [product] });
      expect(await runCategoryCollectionForMonitor(store, category.id, date, { collector: refreshed })).toMatchObject({ status: "success" });

      const scope = { categoryId: category.id, orgId: category.orgId, date };
      const rankScope = { sourceType: "category_bestseller", sourceId: category.id, date } as const;
      expect(store.listCategorySnapshots(scope)).toMatchObject([{ asin: product.asin, categoryName: "Renamed category" }]);
      expect(store.listBsrRankHistory(rankScope)).toMatchObject([{ asin: product.asin }]);
      expect(store.listBsrSnapshotQuality(rankScope)).toMatchObject([{ category: "Renamed category", qualityStatus: "ok" }]);
      expect(store.listProductPriceHistory(scope)).toMatchObject([{ asin: product.asin }]);
      expect(store.listBrandMatrix(scope)).toMatchObject([{ brand: "New Brand" }]);
      expect(store.getCategoryReport(date, category.id, category.orgId)).toContain("Renamed category");
    } finally {
      db.close();
    }
  });

  it("passes abort signals to the collector and skips failure writes after abort", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({
      keyword: "cordless leaf blower",
      marketplace: "amazon.com",
      crawlPages: 1,
      status: "enabled"
    });
    const controller = new AbortController();
    const collector: AmazonSearchCollector = {
      async collect(_keyword, _date, options) {
        expect(options?.signal).toBe(controller.signal);
        controller.abort();
        throw new Error("browser closed after abort");
      }
    };

    await expect(
      runCollectionForKeyword(store, keyword.id, "2026-05-17", { collector, signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(store.listTaskLogs()).toHaveLength(0);
    expect(store.listSnapshots({ date: "2026-05-17" })).toHaveLength(0);
  });

  it("rolls back collected facts when the lease is lost at transaction commit", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({
      keyword: "cordless leaf blower",
      marketplace: "amazon.com",
      crawlPages: 1,
      status: "enabled"
    });
    const collector = new ControlledAmazonSearchCollector({
      "2026-05-17": [product("B0LEASELOSS1", "Lease Guard Blower", 99.99, null, false)]
    });

    await expect(runCollectionForKeyword(store, keyword.id, "2026-05-17", {
      collector,
      ensureActive: () => {
        if (store.listSnapshots({ date: "2026-05-17", keywordId: keyword.id }).length > 0) {
          throw new DOMException("lost lease", "AbortError");
        }
      }
    })).rejects.toMatchObject({ name: "AbortError" });

    expect(store.listSnapshots({ date: "2026-05-17", keywordId: keyword.id })).toHaveLength(0);
    expect(store.listTaskLogs()).toHaveLength(0);
    db.close();
  });
});

  it("creates keyword-side merchandising events from detail-page snapshot fields", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({ keyword: "countertop ice maker", marketplace: "amazon.com", crawlPages: 1, status: "enabled" });
    const before = {
      ...product("B0KEYMERCH1", "Acme Ice Maker", 109.99, null, false),
      cardBadge: null,
      boughtInPastMonth: 1000,
      ratingDistribution: { fiveStar: 90, fourStar: 6, threeStar: 2, twoStar: 1, oneStar: 1 },
      hasAplusContent: false,
      hasVideo: false,
      hasBrandStory: false,
      detailCollectedAt: "2026-05-16T10:00:00.000Z"
    };
    const after = {
      ...product("B0KEYMERCH1", "Acme Ice Maker", 109.99, null, false),
      cardBadge: "Amazon's Choice",
      boughtInPastMonth: 5000,
      ratingDistribution: { fiveStar: 70, fourStar: 20, threeStar: 6, twoStar: 2, oneStar: 2 },
      hasAplusContent: true,
      hasVideo: true,
      hasBrandStory: false,
      detailCollectedAt: "2026-05-17T10:00:00.000Z"
    };
    const collector = new ControlledAmazonSearchCollector({
      "2026-05-16": [before],
      "2026-05-17": [after]
    });

    await runCollectionForKeyword(store, keyword.id, "2026-05-16", { collector });
    await runCollectionForKeyword(store, keyword.id, "2026-05-17", { collector });
    // Rerunning the same day keeps a single event per type.
    await runCollectionForKeyword(store, keyword.id, "2026-05-17", { collector });

    const events = store.listInsightEvents({ orgId: keyword.orgId, date: "2026-05-17", asin: "B0KEYMERCH1", limit: 50 });
    expect(events.map((event) => event.eventType)).toEqual(
      expect.arrayContaining(["BADGE_CHANGED", "RATING_STRUCTURE_SHIFT", "PURCHASE_SURGE", "LISTING_ASSET_UPGRADE"])
    );
    expect(events.filter((event) => event.eventType === "BADGE_CHANGED")).toHaveLength(1);
    expect(events.find((event) => event.eventType === "LISTING_ASSET_UPGRADE")).toMatchObject({
      keywordId: keyword.id,
      categoryId: null
    });
    expect(events.find((event) => event.eventType === "BADGE_CHANGED")).toMatchObject({
      keywordId: keyword.id,
      categoryId: null,
      evidence: { badgeBefore: null, badgeAfter: "Amazon's Choice", keyword: "countertop ice maker" }
    });
    expect(events.find((event) => event.eventType === "RATING_STRUCTURE_SHIFT")?.evidence).toMatchObject({
      fiveStarShareBefore: 90,
      fiveStarShareAfter: 70
    });
    expect(events.find((event) => event.eventType === "PURCHASE_SURGE")?.evidence).toMatchObject({
      boughtInPastMonthBefore: 1000,
      boughtInPastMonthAfter: 5000
    });

    const badge = events.find((event) => event.eventType === "BADGE_CHANGED")!;
    const category = store.createCategoryMonitor({
      name: "Ice Makers", marketplace: keyword.marketplace, categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs"
    });
    const categoryBadge = store.upsertInsightEvent({
      ...badge, id: "category-badge", categoryId: category.id, keywordId: null, eventLevel: "P0", scoreTotal: 999
    });
    // The first write lowers the keyword event's priority. The next occurrence must defer to the category event.
    store.upsertInsightEvent({ ...badge, eventLevel: "P0", scoreTotal: 1000 });
    const [storedSnapshot] = store.listSnapshots({ keywordId: keyword.id, date: "2026-05-17" });
    const previous = store.listSnapshots({ keywordId: keyword.id, date: "2026-05-16" });
    generateKeywordSnapshotDiffEvents(store, keyword, "2026-05-17", [
      storedSnapshot, { ...storedSnapshot, cardBadge: "Overall Pick" }
    ], previous);
    expect(store.getInsightEvent(badge.id)?.scoreTotal).toBeLessThan(999);
    expect(store.getInsightEvent(badge.id)?.evidence.badgeAfter).toBe("Amazon's Choice");
    expect(store.getInsightEvent(categoryBadge.id)).toEqual(categoryBadge);

    db.close();
  });

  it("stores the SERP results header per page as market-size evidence", async () => {
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    const keyword = store.createKeyword({ keyword: "countertop ice maker", marketplace: "amazon.com", crawlPages: 1, status: "enabled" });
    let capturedRetry: { shouldSkip(asin: string, marketplace: string): string | null } | undefined;
    const collector: AmazonSearchCollector = {
      async collect(_keyword, _date, options) {
        capturedRetry = options?.detailRetry;
        options?.onPhaseStats?.({ pageCount: 1, cardCount: 16, detailCount: 15, listMs: 1_700, detailMs: 21_400 });
        return [{
          pageNo: 1,
          products: [product("B0SUMMARY01", "Acme Ice Maker", 109.99, null, false)],
          url: "https://www.amazon.com/s?k=countertop+ice+maker&page=1",
          meta: { start: 1, end: 16, total: 20000, perPage: 16, text: '1-16 of over 20,000 results for "countertop ice maker"' }
        }];
      }
    };

    const taskLog = await runCollectionForKeyword(store, keyword.id, "2026-05-18", { collector });
    // The collector's phase split lands on the task log so performance history is queryable.
    expect(taskLog).toMatchObject({
      pageCount: 1,
      listMs: 1_700,
      detailMs: 21_400,
      cardCount: 16,
      detailCount: 15
    });

    // The pipeline hands the collector a store-backed retry memory, so a page that
    // keeps failing is skipped on the next run instead of being re-loaded.
    expect(capturedRetry).toBeTruthy();
    expect(capturedRetry!.shouldSkip("B0SUMMARY01", "amazon.com")).toBeNull();
    store.recordDetailFailure({
      orgId: keyword.orgId,
      marketplace: "amazon.com",
      asin: "B0SUMMARY01",
      error: "timeout",
      nextRetryAt: new Date(Date.now() + 3_600_000).toISOString()
    });
    expect(capturedRetry!.shouldSkip("B0SUMMARY01", "amazon.com")).toContain("cooling down");

    const summary = store.listKeywordSerpSummaries({ keywordId: keyword.id, date: "2026-05-18" });
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({
      pageNo: 1,
      resultStart: 1,
      resultEnd: 16,
      resultTotal: 20000,
      resultsPerPage: 16
    });
    expect(summary[0].resultText).toContain("20,000 results");

    db.close();

  });

  it.each([
    { day1: "2026-05-15", consecutive: true },
    { day1: "2026-05-14", consecutive: false }
  ])("uses one competition query for the report and ads-pressure event ($day1)", async ({ day1, consecutive }) => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const keyword = store.createKeyword({ keyword: "ads pressure", marketplace: "amazon.com", crawlPages: 1 });
      const day2 = "2026-05-16";
      const date = "2026-05-17";
      const base = [
        product("B0ADSP0001", "Ads One", 100, null, false),
        product("B0ADSP0002", "Ads Two", 100, null, false),
        product("B0ADSP0003", "Ads Three", 100, null, false),
        product("B0ADSP0004", "Ads Four", 100, null, true)
      ];
      const sponsoredCount = (count: number) => base.map((item, index) => ({ ...item, isSponsored: index < count }));
      const collector = new ControlledAmazonSearchCollector({
        "2026-05-09": sponsoredCount(4),
        "2026-05-10": sponsoredCount(0).slice(0, 2),
        [day1]: sponsoredCount(1),
        [day2]: sponsoredCount(2),
        [date]: sponsoredCount(3)
      });

      for (const historyDate of ["2026-05-09", "2026-05-10", day1, day2]) {
        expect(await runCollectionForKeyword(store, keyword.id, historyDate, { collector })).toMatchObject({ status: "success" });
      }
      const readCompetition = vi.spyOn(store, "listKeywordCompetition");
      expect(await runCollectionForKeyword(store, keyword.id, date, { collector })).toMatchObject({ status: "success" });

      const events = store.listInsightEvents({ orgId: keyword.orgId, date, eventType: "ADS_PRESSURE_RISING", limit: 10 });
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ keywordId: keyword.id, asin: null });
      expect(events[0].evidence.evidenceItems).toContain("广告位占比 75%（3/4）");
      expect(events[0].evidence.evidenceItems).toContain("前 7 天广告占比 30%，上升 45pt");
      const rising = "广告占比连续 3 天上升：25% → 50% → 75%";
      if (consecutive) {
        expect(events[0].eventLevel).toBe("P1");
        expect(events[0].evidence.evidenceItems).toContain(rising);
      } else {
        expect(events[0].evidence.evidenceItems).not.toEqual(
          expect.arrayContaining([expect.stringContaining("广告占比连续 3 天上升")])
        );
      }
      expect(store.getDailyReport(date, keyword.keyword, keyword.orgId)).toContain("广告位：3/4（75%），较前 7 天 30%（+45pt）");
      expect(readCompetition).toHaveBeenCalledExactlyOnceWith(keyword.id, "2026-05-10", "2026-05-16");

      // A rerun of the same day upserts the same event instead of duplicating it.
      expect(await runCollectionForKeyword(store, keyword.id, date, { collector })).toMatchObject({ status: "success" });
      expect(store.listInsightEvents({ orgId: keyword.orgId, date, eventType: "ADS_PRESSURE_RISING", limit: 10 })).toHaveLength(1);
    } finally {
      db.close();
    }
  });


function product(asin: string, title: string, currentPrice: number, couponText: string | null, isSponsored: boolean): SerpProductInput {
  return {
    asin,
    title,
    brand: title.split(" ")[0],
    imageUrl: `https://example.com/${asin}.jpg`,
    productUrl: `https://www.amazon.com/dp/${asin}`,
    currentPrice,
    originalPrice: null,
    couponText,
    currency: "$",
    rating: 4.4,
    reviewCount: 500,
    iceType: asin === "B0VOLTMAX9" ? "bullet" : "unknown",
    isSponsored,
    isPrime: true,
    dealBadge: null,
    deliveryText: "Tomorrow",
    bsrRank: asin === "B0ACME600F" ? 1234 : null,
    bsrCategory: asin === "B0ACME600F" ? "Patio, Lawn & Garden" : null,
    bsrText: asin === "B0ACME600F" ? "#1,234 in Patio, Lawn & Garden" : null,
    bestsellerRanks: asin === "B0ACME600F" ? [{ rank: 12, category: "Leaf Blowers", url: "https://www.amazon.com/gp/bestsellers/lawn-garden/123" }] : [],
    detailCollectedAt: "2026-05-17T00:00:00.000Z"
  };
}

function categoryProduct(asin: string, title: string, rating: number): BestSellerProductInput {
  return {
    rank: 1,
    asin,
    title,
    brand: "Acme",
    imageUrl: `https://example.com/${asin}-${title.includes("Pro") ? "new" : "old"}.jpg`,
    productUrl: `https://www.amazon.com/dp/${asin}`,
    currentPrice: 109.99,
    originalPrice: null,
    couponText: null,
    currency: "$",
    rating,
    reviewCount: 500,
    isPrime: true,
    dealBadge: null,
    bsrRank: 1,
    bsrCategory: "Ice Makers"
  };
}

describe("pipeline circuit breaker and error classification telemetry", () => {
  it("trips per-marketplace breaker for keyword collection and isolates other marketplaces and task types", async () => {
    process.env.AMAZON_COLLECT_BREAKER_THRESHOLD = "2";
    process.env.AMAZON_COLLECT_BREAKER_PAUSE_MS = "120000";
    process.env.AMAZON_COLLECT_BLOCKED_COOLDOWN_MS = "30000";
    process.env.AMAZON_COLLECT_KEYWORD_CONCURRENCY = "1";

    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    try {
      const us1 = store.createKeyword({ keyword: "us one", marketplace: "amazon.com", status: "enabled" });
      const us2 = store.createKeyword({ keyword: "us two", marketplace: "amazon.com", status: "enabled" });
      const us3 = store.createKeyword({ keyword: "us three", marketplace: "amazon.com", status: "enabled" });
      const uk1 = store.createKeyword({ keyword: "uk one", marketplace: "amazon.co.uk", status: "enabled" });
      const usCategory = store.createCategoryMonitor({ name: "US BSR", marketplace: "amazon.com", categoryUrl: "https://www.amazon.com/gp/bestsellers/home", crawlTopN: 1, status: "enabled" });

      const visitedKeywords: string[] = [];
      const searchCollector: AmazonSearchCollector = {
        async collect(keyword, _date, opts) {
          visitedKeywords.push(keyword.keyword);
          if (keyword.marketplace === "amazon.com") {
            opts?.onPhaseStats?.({
              pageCount: 1,
              cardCount: 0,
              detailCount: 0,
              listMs: 100,
              detailMs: 0,
              detailBreakerTripped: true,
              zipVerified: false
            });
            throw new AmazonThrottleError("Amazon throttled search collection (HTTP 429)", 429, 45_000);
          }
          opts?.onPhaseStats?.({
            pageCount: 1,
            cardCount: 1,
            detailCount: 1,
            listMs: 50,
            detailMs: 25,
            detailBreakerTripped: false,
            zipVerified: true
          });
          return [{ pageNo: 1, url: "u", products: [product("B0UKITEM01", "UK Kettle", 39.99, null, false)] }];
        }
      };

      const categoryCollector: AmazonBestSellerCollector = {
        async collect(_category, _date, opts) {
          opts?.onPhaseStats?.({ pageCount: 1, cardCount: 1, detailCount: 0, listMs: 20, detailMs: 0, zipVerified: true });
          return [{ pageNo: 1, url: "u", products: [categoryProduct("B0USBSR001", "US Top", 4.7)] }];
        }
      };

      const logs = await runCollectionForAll(store, "2026-05-17", { collector: searchCollector, forceRefresh: true });
      // us1 & us2 failed and tripped (keyword_collect, amazon.com); us3 skipped before collect; uk1 still ran.
      expect(visitedKeywords).toEqual(["us one", "us two", "uk one"]);
      expect(logs).toHaveLength(3);
      expect(logs[0]).toMatchObject({ status: "failed", retryable: true });
      expect(logs[0].retryAfterMs).toBeGreaterThanOrEqual(45_000);
      expect(logs[2].status).toBe("success");

      // Direct run for us3 even with forceRefresh: true is deferred immediately by breaker.
      const deferred = await runCollectionForKeyword(store, us3.id, "2026-05-17", {
        collector: searchCollector,
        forceRefresh: true
      });
      expect(deferred).toMatchObject({ status: "failed", retryable: true, deferredByCooldown: true });
      expect(deferred.retryAfterMs).toBeGreaterThan(0);
      expect(visitedKeywords).toEqual(["us one", "us two", "uk one"]);

      // Category collection on amazon.com has its own breaker and still succeeds.
      const catResult = await runCategoryCollectionForMonitor(store, usCategory.id, "2026-05-17", { collector: categoryCollector });
      expect(catResult.status).toBe("success");
      const catTelemetry = extractTaskLogTelemetry(store.listTaskLogs(20).find((entry) => entry.id === catResult.id)!);
      expect(catTelemetry.zipVerified).toBe(true);

      const us1Telemetry = extractTaskLogTelemetry(store.listTaskLogs(20).find((entry) => entry.keyword === "us one")!);
      expect(us1Telemetry).toMatchObject({
        errorCategory: "throttled",
        httpStatus: 429,
        detailBreakerTripped: true,
        zipVerified: false
      });
      expect(getCollectionBreakerStates()).toEqual([
        expect.objectContaining({ taskType: "keyword_collect", marketplace: "amazon.com", consecutiveBlocks: 2 })
      ]);
    } finally {
      db.close();
    }
  });

  it("classifies redirect, proxy exhaustion, and category strict BSR failures accurately", async () => {
    process.env.AMAZON_COLLECT_BREAKER_THRESHOLD = "1";
    process.env.AMAZON_COLLECT_BREAKER_PAUSE_MS = "60000";
    process.env.AMAZON_COLLECT_CATEGORY_CONCURRENCY = "1";
    const db = new DatabaseSync(":memory:");
    initSchema(db);
    const store = createStore(db);
    try {
      const kw = store.createKeyword({ keyword: "redirect test", marketplace: "amazon.de", status: "enabled" });
      const redirectCollector: AmazonSearchCollector = {
        async collect() {
          throw new MarketplaceRedirectError("amazon.de", "amazon.com", "https://www.amazon.com/dp/X");
        }
      };

      const withoutProxy = await runCollectionForKeyword(store, kw.id, "2026-05-17", { collector: redirectCollector });
      expect(withoutProxy).toMatchObject({ status: "failed", retryable: false });
      expect(withoutProxy.retryAfterMs).toBeUndefined();
      expect(extractTaskLogTelemetry(store.listTaskLogs(10)[0])).toMatchObject({ errorCategory: "redirect" });

      process.env.AMAZON_COLLECT_PROXIES = "http://user:pass@127.0.0.1:8080";
      ProxyPool.resetInstance();
      const withProxy = await runCollectionForKeyword(store, kw.id, "2026-05-17", { collector: redirectCollector });
      expect(withProxy).toMatchObject({ status: "failed", retryable: true });

      const exhaustedCollector: AmazonSearchCollector = {
        async collect() {
          throw new ProxyPoolExhaustedError("All static proxies exhausted");
        }
      };
      const exhausted = await runCollectionForKeyword(store, kw.id, "2026-05-17", { collector: exhaustedCollector });
      expect(exhausted).toMatchObject({ status: "failed", retryable: true });
      expect(exhausted.retryAfterMs).toBeGreaterThan(0);

      // Category pipeline breaker stops runCategoryCollectionForAll cleanly while StrictBsrCountError stays retryable.
      const c1 = store.createCategoryMonitor({ name: "DE BSR 1", marketplace: "amazon.de", categoryUrl: "https://www.amazon.de/gp/bestsellers/a", crawlTopN: 10, status: "enabled" });
      const c2 = store.createCategoryMonitor({ name: "DE BSR 2", marketplace: "amazon.de", categoryUrl: "https://www.amazon.de/gp/bestsellers/b", crawlTopN: 10, status: "enabled" });
      const strictResult = await runCategoryCollectionForMonitor(store, c1.id, "2026-05-17", {
        collector: { async collect() { return [{ pageNo: 1, url: "u", products: [] }]; } }
      });
      expect(strictResult).toMatchObject({ status: "failed", retryable: true });

      const categoryCalls: number[] = [];
      const catLogs = await runCategoryCollectionForAll(store, "2026-05-17", {
        collector: {
          async collect(cat) {
            categoryCalls.push(cat.id);
            throw new Error("Amazon blocked category collection on page 1");
          }
        }
      });
      expect(categoryCalls).toEqual([c1.id]);
      expect(catLogs).toHaveLength(1);
      expect(catLogs[0]).toMatchObject({ status: "failed", retryable: true });
      expect(catLogs[0].retryAfterMs).toBeGreaterThan(0);
      expect(extractTaskLogTelemetry(store.listTaskLogs(20).find((entry) => entry.id === catLogs[0].id)!))
        .toMatchObject({ errorCategory: "blocked" });
      void c2;
    } finally {
      db.close();
    }
  });
});
