import { describe, expect, it } from "vitest";
import { buildDailyReportMarkdown } from "./markdown-reports.js";

const analysis = {
  changes: [],
  summary: ""
} as never;

const priceBand = { count: 3, minPrice: 19.99, maxPrice: 89.5, averagePrice: 45.75 } as never;

describe("keyword daily report sections", () => {
  it("renders the price band, competition mix and failure list", () => {
    const markdown = buildDailyReportMarkdown({
      date: "2026-12-02",
      keyword: "ice maker",
      analysis,
      priceBand,
      competition: {
        cardCount: 16,
        sponsoredCount: 4,
        badgeCount: 3,
        couponCount: 2,
        previousAdsShare: 20
      },
      failedKeywords: ["nugget ice maker"]
    });

    expect(markdown).toContain("## 五、关键词价格带变化");
    expect(markdown).toContain("样本数：3");
    expect(markdown).toContain("## 六、竞争强度");
    expect(markdown).toContain("4/16（25%）");
    expect(markdown).toContain("+5pt");
    expect(markdown).toContain("带徽章商品：3 个");
    expect(markdown).toContain("带优惠券商品：2 个");
    expect(markdown).toContain("## 七、采集异常");
    expect(markdown).toContain("- nugget ice maker");
  });

  it("explains missing SERP evidence instead of inventing shares", () => {
    const markdown = buildDailyReportMarkdown({
      date: "2026-12-02",
      keyword: "ice maker",
      analysis,
      priceBand,
      competition: null
    });

    expect(markdown).toContain("- 无 SERP 快照");
    expect(markdown).not.toContain("广告位：");
  });
});
