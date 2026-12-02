import { describe, expect, it } from "vitest";
import { buildBrandMatrixSnapshots } from "./brand-matrix.js";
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
