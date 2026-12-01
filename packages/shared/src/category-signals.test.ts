import { describe, expect, it } from "vitest";
import { analyzeCategorySignals } from "./category-signals.js";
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

const DETAIL_READ_AT = "2026-12-03T10:00:00.000Z";

describe("analyzeCategorySignals merchandising badge changes", () => {
  it("reports a badge gain only when both days read the detail page", () => {
    const signals = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 8, cardBadge: "Amazon's Choice", detailCollectedAt: DETAIL_READ_AT })],
      yesterday: [snapshot({ rank: 8, cardBadge: null, detailCollectedAt: DETAIL_READ_AT })]
    });

    expect(signals).toContainEqual(
      expect.objectContaining({ signalType: "badge_gained", alertLevel: "high", asin: "B0BADGE001" })
    );
  });

  it("reports a badge loss and a badge swap", () => {
    const lost = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 30, cardBadge: null, detailCollectedAt: DETAIL_READ_AT })],
      yesterday: [snapshot({ rank: 30, cardBadge: "Overall Pick", detailCollectedAt: DETAIL_READ_AT })]
    });
    expect(lost).toContainEqual(expect.objectContaining({ signalType: "badge_lost", alertLevel: "low" }));

    const swapped = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 12, cardBadge: "Best Seller", detailCollectedAt: DETAIL_READ_AT })],
      yesterday: [snapshot({ rank: 12, cardBadge: "Amazon's Choice", detailCollectedAt: DETAIL_READ_AT })]
    });
    expect(swapped).toContainEqual(
      expect.objectContaining({ signalType: "badge_gained", asin: "B0BADGE001" })
    );
    expect(swapped.find((signal) => signal.signalType === "badge_gained")?.content).toContain("changed from");
  });

  it("never treats an uncollected detail page as a missing badge", () => {
    // Yesterday's detail pass covered this product, today's did not. That is
    // "unknown", not "the badge was removed".
    const skippedToday = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 8, cardBadge: null, detailCollectedAt: null })],
      yesterday: [snapshot({ rank: 8, cardBadge: "Amazon's Choice", detailCollectedAt: DETAIL_READ_AT })]
    });
    expect(skippedToday.some((signal) => signal.signalType.startsWith("badge_"))).toBe(false);

    const skippedYesterday = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 8, cardBadge: "Amazon's Choice", detailCollectedAt: DETAIL_READ_AT })],
      yesterday: [snapshot({ rank: 8, cardBadge: null, detailCollectedAt: null })]
    });
    expect(skippedYesterday.some((signal) => signal.signalType.startsWith("badge_"))).toBe(false);
  });

  it("does not emit a badge signal when nothing changed", () => {
    const signals = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 8, cardBadge: "Amazon's Choice", detailCollectedAt: DETAIL_READ_AT })],
      yesterday: [snapshot({ rank: 8, cardBadge: "Amazon's Choice", detailCollectedAt: DETAIL_READ_AT })]
    });
    expect(signals.some((signal) => signal.signalType.startsWith("badge_"))).toBe(false);
  });
});

describe("analyzeCategorySignals young listings", () => {
  it("raises a new entry to high alert when the listing is under 90 days old", () => {
    const signals = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 30, dateFirstAvailable: "2026-11-10" })],
      yesterday: []
    });

    const entry = signals.find((item) => item.signalType === "new_top_50");
    expect(entry).toMatchObject({ alertLevel: "high", asin: "B0BADGE001" });
    expect(entry?.content).toContain("only 23 days old");
    expect(signals.find((item) => item.signalType === "new_product_breakout")?.content).toContain("2026-11-10");
  });

  it("keeps the normal alert level for an older listing or an unknown date", () => {
    const established = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 30, dateFirstAvailable: "2023-04-01" })],
      yesterday: []
    });
    const entry = established.find((item) => item.signalType === "new_top_50");
    expect(entry).toMatchObject({ alertLevel: "medium" });
    expect(entry?.content).not.toContain("days old");

    const unknown = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 30, dateFirstAvailable: null })],
      yesterday: []
    });
    expect(unknown.find((item) => item.signalType === "new_top_50")?.alertLevel).toBe("medium");
  });
});

describe("analyzeCategorySignals listing assets", () => {
  it("reports when a competitor starts investing in the detail page", () => {
    const signals = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({
        rank: 6,
        detailCollectedAt: DETAIL_READ_AT,
        hasAplusContent: true,
        hasVideo: true,
        hasBrandStory: false
      })],
      yesterday: [snapshot({
        rank: 6,
        detailCollectedAt: DETAIL_READ_AT,
        hasAplusContent: false,
        hasVideo: false,
        hasBrandStory: false
      })]
    });

    const signal = signals.find((item) => item.signalType === "listing_asset_gained");
    expect(signal).toBeTruthy();
    expect(signal).toMatchObject({ alertLevel: "high", asin: "B0BADGE001" });
    expect(signal?.content).toContain("A+ content");
    expect(signal?.content).toContain("video");
    expect(signal?.content).not.toContain("brand story");
  });

  it("stays quiet when the asset flags did not change or the detail page was not read", () => {
    const unchanged = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 40, detailCollectedAt: DETAIL_READ_AT, hasAplusContent: true })],
      yesterday: [snapshot({ rank: 40, detailCollectedAt: DETAIL_READ_AT, hasAplusContent: true })]
    });
    expect(unchanged.some((item) => item.signalType === "listing_asset_gained")).toBe(false);

    // Today's collection skipped the detail page: the flags are null, which must
    // not be read as "the competitor removed the assets".
    const skippedToday = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 40, detailCollectedAt: null, hasAplusContent: null })],
      yesterday: [snapshot({ rank: 40, detailCollectedAt: DETAIL_READ_AT, hasAplusContent: false })]
    });
    expect(skippedToday.some((item) => item.signalType === "listing_asset_gained")).toBe(false);
  });
});

function snapshot(overrides: Partial<BestsellerRankSnapshot>): BestsellerRankSnapshot {
  return {
    categoryId: 1,
    categoryName: "Ice Makers",
    marketplace: "amazon.com",
    snapshotDate: "2026-12-02",
    rank: 10,
    asin: "B0BADGE001",
    title: "Acme Nugget Ice Maker",
    brand: "Acme",
    imageUrl: "https://example.com/1.jpg",
    productUrl: "https://www.amazon.com/dp/B0BADGE001",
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
    detailCollectedAt: null,
    ...overrides
  };
}

describe("analyzeCategorySignals rating structure and purchase heat", () => {
  it("flags a material 5-star share drop and ignores small drift", () => {
    const dropped = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 12, detailCollectedAt: DETAIL_READ_AT, ratingDistribution: distribution(70) })],
      yesterday: [snapshot({ rank: 12, detailCollectedAt: DETAIL_READ_AT, ratingDistribution: distribution(90) })]
    });
    expect(dropped).toContainEqual(
      expect.objectContaining({ signalType: "rating_share_down", alertLevel: "high", asin: "B0BADGE001" })
    );

    const drift = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 30, detailCollectedAt: DETAIL_READ_AT, ratingDistribution: distribution(85) })],
      yesterday: [snapshot({ rank: 30, detailCollectedAt: DETAIL_READ_AT, ratingDistribution: distribution(90) })]
    });
    expect(drift.some((signal) => signal.signalType.startsWith("rating_share"))).toBe(false);

    const up = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 30, detailCollectedAt: DETAIL_READ_AT, ratingDistribution: distribution(95) })],
      yesterday: [snapshot({ rank: 30, detailCollectedAt: DETAIL_READ_AT, ratingDistribution: distribution(80) })]
    });
    expect(up).toContainEqual(expect.objectContaining({ signalType: "rating_share_up", alertLevel: "medium" }));
  });

  it("flags a bucketed purchase surge only when it doubles with a real step", () => {
    const surge = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 6, detailCollectedAt: DETAIL_READ_AT, boughtInPastMonth: 5000 })],
      yesterday: [snapshot({ rank: 6, detailCollectedAt: DETAIL_READ_AT, boughtInPastMonth: 1000 })]
    });
    expect(surge).toContainEqual(
      expect.objectContaining({ signalType: "purchases_surge", alertLevel: "high", asin: "B0BADGE001" })
    );

    const singleStep = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 60, detailCollectedAt: DETAIL_READ_AT, boughtInPastMonth: 1500 })],
      yesterday: [snapshot({ rank: 60, detailCollectedAt: DETAIL_READ_AT, boughtInPastMonth: 1000 })]
    });
    expect(singleStep.some((signal) => signal.signalType === "purchases_surge")).toBe(false);
  });

  it("needs detail provenance before comparing rating or purchase values", () => {
    const signals = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: [snapshot({ rank: 8, detailCollectedAt: null, ratingDistribution: distribution(40), boughtInPastMonth: 9000 })],
      yesterday: [
        snapshot({ rank: 8, detailCollectedAt: DETAIL_READ_AT, ratingDistribution: distribution(95), boughtInPastMonth: 1000 })
      ]
    });
    expect(signals.some((signal) => signal.signalType.startsWith("rating_share") || signal.signalType === "purchases_surge")).toBe(
      false
    );
  });
});

function distribution(fiveStar: number) {
  const rest = Math.round((100 - fiveStar) / 4);
  return { fiveStar, fourStar: rest, threeStar: rest, twoStar: rest, oneStar: 100 - fiveStar - rest * 3 };
}

describe("analyzeCategorySignals brand concentration", () => {
  const page = (brands: string[]) =>
    brands.map((brand, index) => snapshot({ rank: index + 1, brand }));

  it("reports a CR3 jump as a category-level signal", () => {
    const yesterday = page(Array.from({ length: 20 }, (_, index) => `Brand${index}`));
    const today = page([
      "Acme", "Acme", "Acme", "Acme", "Acme", "Acme", "Breeze", "Breeze", "Coral", "Coral",
      "D", "E", "F", "G", "H", "I", "J", "K", "L", "M"
    ]);

    const signals = analyzeCategorySignals({ category, date: "2026-12-03", today, yesterday });

    expect(signals).toContainEqual(
      expect.objectContaining({
        signalType: "brand_concentration_surge",
        alertLevel: "high",
        asin: null,
        content: expect.stringContaining("Top20 品牌集中度 CR3")
      })
    );
  });

  it("stays quiet when the concentration is flat", () => {
    const yesterday = page(Array.from({ length: 20 }, (_, index) => `Brand${index}`));
    const today = page(Array.from({ length: 20 }, (_, index) => `Brand${index}`));
    const signals = analyzeCategorySignals({ category, date: "2026-12-03", today, yesterday });
    expect(signals.some((signal) => signal.signalType === "brand_concentration_surge")).toBe(false);
  });
});

describe("analyzeCategorySignals brand concentration threshold", () => {
  const page = (brands: string[]) => brands.map((brand, index) => snapshot({ rank: index + 1, brand }));
  const yesterday = page(Array.from({ length: 20 }, (_, index) => `Brand${index}`));
  // 10 distinct brands + Acme x5 + Breeze x5 -> CR3 50% vs 15% => +35pt.
  const concentrated = page([
    "Acme", "Acme", "Acme", "Acme", "Acme", "Breeze", "Breeze", "Breeze", "Breeze", "Breeze",
    "C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9", "C10"
  ]);

  it("respects a custom threshold", () => {
    const quiet = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: concentrated,
      yesterday,
      brandConcentrationThresholdPoints: 45
    });
    expect(quiet.some((signal) => signal.signalType === "brand_concentration_surge")).toBe(false);

    const fired = analyzeCategorySignals({
      category,
      date: "2026-12-03",
      today: concentrated,
      yesterday,
      brandConcentrationThresholdPoints: 30
    });
    expect(fired).toContainEqual(
      expect.objectContaining({ signalType: "brand_concentration_surge", alertLevel: "medium" })
    );
  });
});
