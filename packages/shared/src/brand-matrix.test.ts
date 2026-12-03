import { describe, expect, it } from "vitest";
import { buildBrandMatrixSnapshots, classifyBrandQuadrants, findBrandPriceQualityOpportunities, summarizeBrandQuadrants } from "./brand-matrix.js";
import type { BestsellerRankSnapshot, CategoryMonitor } from "./types.js";

const category: CategoryMonitor = {
  id: 1,
  orgId: 1,
  name: "Ice Makers",
  marketplace: "amazon.com",
  categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/home-garden/2399939011",
  categoryPath: null,
  crawlTopN: 100,
  status: "enabled",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  lastCollectedAt: null,
  todayStatus: "pending"
} as CategoryMonitor;

describe("buildBrandMatrixSnapshots merchandising aggregates", () => {
  it("aggregates badge coverage, monthly-purchase heat and the 5-star share", () => {
    const [acme] = buildBrandMatrixSnapshots({
      category,
      date: "2026-12-04",
      today: [
        snapshot({ asin: "B0ACME0001", rank: 3, brand: "Acme", cardBadge: "Amazon's Choice", boughtInPastMonth: 2000, fiveStar: 80 }),
        snapshot({ asin: "B0ACME0002", rank: 8, brand: "Acme", cardBadge: null, boughtInPastMonth: 1000, fiveStar: 60 }),
        snapshot({ asin: "B0ACME0003", rank: 15, brand: "Acme", cardBadge: "Best Seller", boughtInPastMonth: null, fiveStar: null })
      ],
      yesterday: []
    });

    expect(acme).toMatchObject({
      brand: "Acme",
      badgeCount: 2,
      boughtInPastMonthTotal: 3000,
      // Average of the two known shares (80, 60); the unread product is skipped.
      fiveStarShareAvg: 70
    });
  });

  it("reports no 5-star share when no product exposed a histogram", () => {
    const [brand] = buildBrandMatrixSnapshots({
      category,
      date: "2026-12-04",
      today: [snapshot({ asin: "B0PLAIN001", rank: 5, brand: "Plain", fiveStar: null })],
      yesterday: []
    });

    expect(brand).toMatchObject({ badgeCount: 0, boughtInPastMonthTotal: 0, fiveStarShareAvg: null });
  });
});

function snapshot(
  overrides: Partial<BestsellerRankSnapshot> & { fiveStar?: number | null }
): BestsellerRankSnapshot {
  const fiveStar = overrides.fiveStar ?? null;
  const { fiveStar: _ignored, ...rest } = overrides;
  void _ignored;
  return {
    categoryId: 1,
    categoryName: "Ice Makers",
    marketplace: "amazon.com",
    snapshotDate: "2026-12-04",
    rank: 10,
    asin: "B0DEFAULT1",
    title: "Acme Nugget Ice Maker",
    brand: "Acme",
    imageUrl: "https://example.com/1.jpg",
    productUrl: "https://www.amazon.com/dp/B0DEFAULT1",
    currentPrice: 99.99,
    originalPrice: null,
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
    bsrRank: 10,
    bsrCategory: "Ice Makers",
    cardBadge: null,
    boughtInPastMonth: null,
    ratingDistribution: fiveStar === null ? null : { fiveStar, fourStar: 10, threeStar: 5, twoStar: 3, oneStar: 2 },
    ...rest
  };
}

describe("brand matrix price band", () => {
  it("summarises the price band of a brand's ranked listings", () => {
    const snapshots = buildBrandMatrixSnapshots({
      category: { id: 1, name: "Ice Makers", marketplace: "amazon.com", crawlTopN: 100 } as never,
      date: "2026-12-02",
      today: [
        { asin: "B0PRICE001", rank: 3, brand: "Acme", currentPrice: 100, productCount: 1 } as never,
        { asin: "B0PRICE002", rank: 9, brand: "Acme", currentPrice: 300, productCount: 1 } as never
      ],
      yesterday: []
    });

    expect(snapshots[0]).toMatchObject({ brand: "Acme", avgPrice: 200, minPrice: 100, maxPrice: 300 });
  });
});

describe("brand matrix quality averages", () => {
  it("averages rating and review count across the brand's ranked listings", () => {
    const snapshots = buildBrandMatrixSnapshots({
      category: { id: 1, name: "Ice Makers", marketplace: "amazon.com", crawlTopN: 100 } as never,
      date: "2026-12-02",
      today: [
        { asin: "B0RATE0001", rank: 2, brand: "Acme", rating: 4.2, reviewCount: 1000, productCount: 1 } as never,
        { asin: "B0RATE0002", rank: 7, brand: "Acme", rating: 4.6, reviewCount: 500, productCount: 1 } as never
      ],
      yesterday: []
    });

    expect(snapshots[0]).toMatchObject({ brand: "Acme", avgRating: 4.4, avgReviewCount: 750 });
  });
});

describe("findBrandPriceQualityOpportunities", () => {
  const brand = (overrides: Record<string, unknown>) => ({
    categoryId: 1,
    categoryName: "Ice Makers",
    marketplace: "amazon.com",
    snapshotDate: "2026-12-02",
    brand: "Brand",
    productCountTop20: 1,
    productCountTop50: 2,
    productCountTop100: 5,
    bestRank: 3,
    newEntryCount: 0,
    rankUpCount: 0,
    rankDownCount: 0,
    couponCount: 0,
    dealCount: 0,
    priceDownCount: 0,
    fiveStarShareAvg: null,
    topAsins: [],
    ...overrides
  }) as never;

  it("returns well-rated brands below the median price", () => {
    const opportunities = findBrandPriceQualityOpportunities([
      brand({ brand: "Premium", avgPrice: 300, avgRating: 4.2, avgReviewCount: 900 }),
      brand({ brand: "Acme", avgPrice: 100, avgRating: 4.6, avgReviewCount: 700 }),
      brand({ brand: "Budget", avgPrice: 60, avgRating: 3.8, avgReviewCount: 100 })
    ]);
    expect(opportunities.map((item) => item.brand)).toEqual(["Acme"]);
    expect(opportunities[0]).toMatchObject({ avgPrice: 100, avgRating: 4.6 });
  });

  it("ignores brands without price/rating evidence or with too few listings", () => {
    expect(
      findBrandPriceQualityOpportunities([
        brand({ brand: "NoPrice", avgRating: 4.6 }),
        brand({ brand: "NoRating", avgPrice: 50 }),
        brand({ brand: "Thin", avgPrice: 50, avgRating: 4.6, productCountTop100: 1 })
      ])
    ).toEqual([]);
  });
});

describe("findBrandPriceQualityOpportunities thresholds", () => {
  it("honours a custom rating floor and listing minimum", () => {
    const snapshot = (overrides: Record<string, unknown>) => ({
      brand: "Brand",
      avgPrice: 50,
      avgRating: 4.1,
      avgReviewCount: 100,
      productCountTop100: 5,
      ...overrides
    }) as never;

    const rows = [snapshot({ brand: "Acme" }), snapshot({ brand: "Other", avgPrice: 500, avgRating: 4.8 })];
    expect(findBrandPriceQualityOpportunities(rows)).toEqual([]);
    expect(findBrandPriceQualityOpportunities(rows, { ratingFloor: 4.0 }).map((item) => item.brand)).toEqual(["Acme"]);
    expect(findBrandPriceQualityOpportunities(rows, { ratingFloor: 4.0, minProducts: 10 })).toEqual([]);
  });
});

describe("summarizeBrandQuadrants", () => {
  const brand = (overrides: Record<string, unknown>) => ({
    brand: "Brand",
    avgPrice: 100,
    avgRating: 4.4,
    avgReviewCount: 100,
    productCountTop100: 5,
    ...overrides
  }) as never;

  it("counts brands by price/rating quadrant around the medians", () => {
    const summary = summarizeBrandQuadrants([
      brand({ brand: "Premium", avgPrice: 300, avgRating: 4.8 }),
      brand({ brand: "Overpriced", avgPrice: 250, avgRating: 3.9 }),
      brand({ brand: "Value", avgPrice: 80, avgRating: 4.6 }),
      brand({ brand: "Cheap", avgPrice: 60, avgRating: 3.7 })
    ]);
    expect(summary).toEqual({
      medianPrice: 165,
      medianRating: 4.25,
      priceHighRatingHigh: 1,
      priceHighRatingLow: 1,
      priceLowRatingHigh: 1,
      priceLowRatingLow: 1,
      total: 4
    });
  });

  it("ignores brands without price or rating evidence", () => {
    expect(summarizeBrandQuadrants([brand({ brand: "NoRating", avgRating: null })])).toEqual({
      medianPrice: null,
      medianRating: null,
      priceHighRatingHigh: 0,
      priceHighRatingLow: 0,
      priceLowRatingHigh: 0,
      priceLowRatingLow: 0,
      total: 0
    });
  });
});

describe("classifyBrandQuadrants", () => {
  it("returns brand names and per-quadrant averages", () => {
    const brand = (overrides: Record<string, unknown>) => ({
      brand: "Brand",
      avgPrice: 100,
      avgRating: 4.4,
      avgReviewCount: 100,
      productCountTop100: 5,
      ...overrides
    }) as never;

    const result = classifyBrandQuadrants([
      brand({ brand: "Premium", avgPrice: 300, avgRating: 4.8 }),
      brand({ brand: "Premium2", avgPrice: 200, avgRating: 4.6 }),
      brand({ brand: "Cheap", avgPrice: 60, avgRating: 3.7 })
    ]);

    expect(result.medianPrice).toBe(200);
    expect(result.highPriceHighRating).toEqual(["Premium"]);
    expect(result.stats.highPriceHighRating).toEqual({ count: 1, avgPrice: 300, avgRating: 4.8 });
    expect(result.stats.highPriceHighRating.count).toBe(result.highPriceHighRating.length);
    expect(result.lowPriceHighRating).toEqual(["Premium2"]);
    expect(result.lowPriceLowRating).toEqual(["Cheap"]);
  });
});
