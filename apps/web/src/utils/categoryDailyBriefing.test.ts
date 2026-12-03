import { describe, expect, it } from "vitest";
import type { BrandMatrixSnapshot } from "@amazon-monitor/shared";
import { brandPriceBandLabel, brandRatingSummary } from "./categoryDailyBriefing";

const brand = (overrides: Partial<BrandMatrixSnapshot> = {}): BrandMatrixSnapshot => ({
  categoryId: 1,
  categoryName: "Ice Makers",
  marketplace: "amazon.com",
  snapshotDate: "2026-12-02",
  brand: "Acme",
  productCountTop20: 1,
  productCountTop50: 1,
  productCountTop100: 1,
  bestRank: 3,
  newEntryCount: 0,
  rankUpCount: 0,
  rankDownCount: 0,
  couponCount: 0,
  dealCount: 0,
  priceDownCount: 0,
  topAsins: [],
  ...overrides
} as BrandMatrixSnapshot);

describe("brandPriceBandLabel", () => {
  it("formats the average with the min-max range", () => {
    expect(brandPriceBandLabel(brand({ avgPrice: 109.99, minPrice: 89.99, maxPrice: 129.99 }))).toBe(
      "$109.99（$89.99–$129.99）"
    );
  });

  it("returns null when no price was observed", () => {
    expect(brandPriceBandLabel(brand())).toBeNull();
  });
});

describe("brandRatingSummary", () => {
  it("formats the average rating with the review count", () => {
    expect(brandRatingSummary(brand({ avgRating: 4.44, avgReviewCount: 750 }))).toBe("4.4★（750 评）");
  });

  it("returns null when no rating was observed", () => {
    expect(brandRatingSummary(brand())).toBeNull();
  });
});
