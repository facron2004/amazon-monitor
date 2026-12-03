import type { AsinWatchState, CompetitorPoolItem } from "@amazon-monitor/shared";
import { describe, expect, it } from "vitest";
import {
  buildCompetitorInsightSuggestion,
  buildCompetitorKpis,
  filterVisibleCompetitors,
  sortCompetitors,
  competitorPricePresets
} from "./competitor-pool";

function makeCompetitor(overrides: Partial<CompetitorPoolItem> = {}): CompetitorPoolItem {
  return {
    id: 1,
    asin: "B0TEST0001",
    marketplace: "amazon.com",
    title: "Test Ice Maker",
    brand: "Acme",
    imageUrl: "https://example.com/image.jpg",
    firstSeenKeyword: "ice maker",
    firstSeenDate: "2026-07-01",
    lastSeenDate: "2026-07-05",
    appearKeywordCount: 1,
    bestRank: 8,
    latestRank: 12,
    lowestPrice: 99,
    latestPrice: 109,
    latestReviewCount: 120,
    latestProductUrl: "https://www.amazon.com/dp/B0TEST0001",
    couponText: null,
    dealBadge: null,
    latestBsrRank: 12,
    latestBsrCategory: "Ice Makers",
    latestBsrText: "#12 in Ice Makers",
    latestBestsellerRanks: [],
    sourceType: "category",
    firstSeenSource: "category",
    latestCategoryName: "Ice Makers",
    latestCategoryRank: 12,
    iceType: null,
    competitorTier: "rising",
    competitorReasons: ["Top20 category competitor"],
    isKeyCompetitor: false,
    status: "active",
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-05T00:00:00.000Z",
    ...overrides,
    orgId: overrides.orgId ?? 1
  };
}

function makeWatchState(overrides: Partial<AsinWatchState> = {}): AsinWatchState {
  return {
    asin: "B0TEST0001",
    watchLevel: "CORE",
    watchReason: "运营手动标为核心竞品",
    firstWatchDate: "2026-07-05",
    lastEventDate: "2026-07-05",
    note: null,
    createdAt: "2026-07-05T00:00:00.000Z",
    updatedAt: "2026-07-05T00:00:00.000Z",
    ...overrides,
    orgId: overrides.orgId ?? 1
  };
}

describe("competitor pool watch-state integration", () => {
  it("includes manually marked CORE watch states in core and watch filters", () => {
    const watchedCore = makeCompetitor({ asin: "B0WATCHCORE", competitorTier: "activity" });
    const tierCore = makeCompetitor({ id: 2, asin: "B0TIERCORE", competitorTier: "core" });
    const normal = makeCompetitor({ id: 3, asin: "B0NORMAL", competitorTier: "rising" });
    const watchStates = [makeWatchState({ asin: "B0WATCHCORE", watchLevel: "CORE" })];

    const coreRows = filterVisibleCompetitors({
      competitors: [watchedCore, tierCore, normal],
      competitorQuery: "",
      competitorSourceFilter: "all",
      competitorTierFilter: "core",
      watchStates
    });
    expect(coreRows.map((item) => item.asin)).toEqual(["B0WATCHCORE", "B0TIERCORE"]);

    const watchRows = filterVisibleCompetitors({
      competitors: [watchedCore, tierCore, normal],
      competitorQuery: "",
      competitorSourceFilter: "all",
      competitorTierFilter: "watch",
      watchStates
    });
    expect(watchRows.map((item) => item.asin)).toEqual(["B0WATCHCORE"]);
  });

  it("counts watched CORE ASINs in the competitor KPI cards", () => {
    const watchedCore = makeCompetitor({ asin: "B0WATCHCORE", competitorTier: "activity" });
    const tierCore = makeCompetitor({ id: 2, asin: "B0TIERCORE", competitorTier: "core" });
    const watchStates = [makeWatchState({ asin: "B0WATCHCORE", watchLevel: "CORE" })];

    const kpis = buildCompetitorKpis([watchedCore, tierCore], undefined, new Date("2026-07-05T00:00:00.000Z"), watchStates);
    expect(kpis.find((item) => item.key === "core")).toMatchObject({
      label: "核心竞品",
      value: 2
    });
  });

  it("prioritizes watched CORE ASINs with Coupon or Deal activity in the insight suggestion", () => {
    const watchedCoreWithCoupon = makeCompetitor({
      asin: "B0WATCHCORE",
      competitorTier: "activity",
      couponText: "Save $20"
    });
    const unmarkedPromo = makeCompetitor({
      id: 2,
      asin: "B0PROMOONLY",
      competitorTier: "activity",
      couponText: "Save $10"
    });
    const watchStates = [makeWatchState({ asin: "B0WATCHCORE", watchLevel: "CORE" })];

    const suggestion = buildCompetitorInsightSuggestion(
      [watchedCoreWithCoupon, unmarkedPromo],
      watchStates
    );

    expect(suggestion.topItems.map((item) => item.asin)).toEqual(["B0WATCHCORE"]);
    expect(suggestion.body).toContain("1 个核心竞品同时存在 Coupon/Deal 活动");
    expect(suggestion.stats.find((item) => item.label === "核心竞品")).toMatchObject({ value: 1 });
  });
});

describe("competitor pool sorting", () => {
  const base = { competitorQuery: "", competitorSourceFilter: "all" as const, competitorTierFilter: "all" as const };

  it("keeps the incoming order for the default mode", () => {
    const items = [
      makeCompetitor({ asin: "B0LOW00001", latestRank: 40 }),
      makeCompetitor({ asin: "B0HIGH0001", latestRank: 3 })
    ];
    expect(sortCompetitors(items, "default").map((item) => item.asin)).toEqual(["B0LOW00001", "B0HIGH0001"]);
  });

  it("puts the newest listings first and unknown dates last", () => {
    const items = [
      makeCompetitor({ asin: "B0UNKNOWN01", dateFirstAvailable: null, latestRank: 1 }),
      makeCompetitor({ asin: "B0OLD00001", dateFirstAvailable: "2023-03-01", latestRank: 2 }),
      makeCompetitor({ asin: "B0NEW00001", dateFirstAvailable: "2026-11-01", latestRank: 9 })
    ];
    expect(sortCompetitors(items, "new_listing").map((item) => item.asin)).toEqual([
      "B0NEW00001",
      "B0OLD00001",
      "B0UNKNOWN01"
    ]);
  });

  it("ranks listings with more detail-page assets first", () => {
    const items = [
      makeCompetitor({ asin: "B0BARE0001", hasAplusContent: false, hasVideo: false, hasBrandStory: false, latestRank: 1 }),
      makeCompetitor({ asin: "B0RICH0001", hasAplusContent: true, hasVideo: true, hasBrandStory: true, latestRank: 30 }),
      makeCompetitor({ asin: "B0MID00001", hasAplusContent: true, hasVideo: false, hasBrandStory: false, latestRank: 5 })
    ];
    expect(sortCompetitors(items, "assets").map((item) => item.asin)).toEqual([
      "B0RICH0001",
      "B0MID00001",
      "B0BARE0001"
    ]);
  });

  it("sorts by rank, reviews and price with unknown values last", () => {
    const items = [
      makeCompetitor({ asin: "B0RANK4001", latestRank: 40, latestReviewCount: 10, latestPrice: 200 }),
      makeCompetitor({ asin: "B0RANK0001", latestRank: null, latestReviewCount: null, latestPrice: null }),
      makeCompetitor({ asin: "B0RANK1201", latestRank: 12, latestReviewCount: 900, latestPrice: 99 })
    ];
    expect(sortCompetitors(items, "rank").map((item) => item.asin)).toEqual(["B0RANK1201", "B0RANK4001", "B0RANK0001"]);
    expect(sortCompetitors(items, "reviews").map((item) => item.asin)).toEqual(["B0RANK1201", "B0RANK4001", "B0RANK0001"]);
    expect(sortCompetitors(items, "price").map((item) => item.asin)).toEqual(["B0RANK1201", "B0RANK4001", "B0RANK0001"]);
  });

  it("sorts the filtered list end to end through filterVisibleCompetitors", () => {
    const items = [
      makeCompetitor({ asin: "B0FILTER001", latestRank: 30, dateFirstAvailable: "2024-01-10" }),
      makeCompetitor({ asin: "B0FILTER002", latestRank: 25, dateFirstAvailable: "2026-10-20" })
    ];
    const sorted = filterVisibleCompetitors({ ...base, competitors: items, competitorSort: "new_listing" });
    expect(sorted.map((item) => item.asin)).toEqual(["B0FILTER002", "B0FILTER001"]);
  });
});

describe("competitor price filter", () => {
  const item = (asin: string, latestPrice: number | null) => ({ asin, latestPrice } as never);

  it("keeps items inside the band and drops unpriced items", () => {
    const competitors = [item("A", 50), item("B", 150), item("C", null)];
    const visible = filterVisibleCompetitors({
      competitors,
      competitorQuery: "",
      competitorSourceFilter: "all",
      competitorTierFilter: "all",
      competitorPriceMin: 100,
      competitorPriceMax: 200
    });
    expect(visible.map((entry) => entry.asin)).toEqual(["B"]);
  });

  it("ignores the band when both bounds are null", () => {
    const competitors = [item("A", 50), item("B", null)];
    const visible = filterVisibleCompetitors({
      competitors,
      competitorQuery: "",
      competitorSourceFilter: "all",
      competitorTierFilter: "all",
      competitorPriceMin: null,
      competitorPriceMax: null
    });
    expect(visible).toHaveLength(2);
  });
});

describe("competitorPricePresets", () => {
  it("derives cheap/mid/premium boundaries from observed prices", () => {
    const presets = competitorPricePresets([
      { latestPrice: 40 },
      { latestPrice: 60 },
      { latestPrice: 80 },
      { latestPrice: 100 },
      { latestPrice: 200 },
      { latestPrice: null }
    ]);
    expect(presets).toEqual({ cheapMax: 60, midMin: 60, midMax: 100, premiumMin: 100 });
  });

  it("returns null boundaries when no price was observed", () => {
    expect(competitorPricePresets([{ latestPrice: null }])).toEqual({
      cheapMax: null,
      midMin: null,
      midMax: null,
      premiumMin: null
    });
  });
});
