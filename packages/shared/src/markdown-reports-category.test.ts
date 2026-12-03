import { describe, expect, it } from "vitest";
import { buildCategoryReportMarkdown } from "./markdown-reports.js";

const category = {
  id: 1,
  name: "Ice Makers",
  marketplace: "amazon.com",
  categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/home-garden/1",
  crawlTopN: 100,
  status: "enabled"
} as never;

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

const snapshot = (asin: string, currentPrice: number | null) => ({
  asin,
  rank: 1,
  brand: "Acme",
  title: `Product ${asin}`,
  currentPrice,
  productUrl: `https://www.amazon.com/dp/${asin}`
}) as never;

describe("category report price/quality sections", () => {
  it("renders the quadrant summary, opportunity list and price distribution", () => {
    const markdown = buildCategoryReportMarkdown({
      date: "2026-12-02",
      category,
      snapshots: [snapshot("B0PRICE001", 40), snapshot("B0PRICE002", 120)],
      brandMatrix: [
        brand({ brand: "Premium", avgPrice: 300, avgRating: 4.8, avgReviewCount: 900 }),
        brand({ brand: "Overpriced", avgPrice: 250, avgRating: 3.9, avgReviewCount: 400 }),
        brand({ brand: "Acme", avgPrice: 80, avgRating: 4.6, avgReviewCount: 700 }),
        brand({ brand: "Cheap", avgPrice: 60, avgRating: 3.7, avgReviewCount: 100 })
      ],
      signals: []
    });

    expect(markdown).toContain("## 九、价格/口碑机会位");
    expect(markdown).toContain(
      "- 口碑/价格四象限：高价高口碑 1 个（均价 $300.00 · 4.8★）、高价低口碑 1 个（均价 $250.00 · 3.9★）、低价高口碑 1 个（均价 $80.00 · 4.6★）、低价低口碑 1 个（均价 $60.00 · 3.7★）"
    );
    expect(markdown).toContain("Acme: $80.00 · 4.6★（评论 700）");
    expect(markdown).toContain("## 十、价格分布");
    expect(markdown).toContain("$0-50 1 件 · $100-200 1 件");
    expect(markdown).toContain("- 价格分位：P25 $60.00 · P50 $80.00 · P75 $100.00");
  });

  it("explains missing evidence instead of inventing counts", () => {
    const markdown = buildCategoryReportMarkdown({
      date: "2026-12-02",
      category,
      snapshots: [snapshot("B0NOPRICE01", null)],
      brandMatrix: [brand({ brand: "NoEvidence", avgPrice: null, avgRating: null, avgReviewCount: null })],
      signals: []
    });

    expect(markdown).toContain("- 口碑/价格四象限：暂无同时具备价格与评分的品牌");
    expect(markdown).toContain("- 暂无满足条件的品牌（需价格与评分均有观测，Top100 上榜 ≥3）");
    expect(markdown).toContain("- 暂无价格观测");
  });
});
