import { describe, expect, it } from "vitest";
import type { KeywordMarketSizePoint } from "@amazon-monitor/shared";
import { competitionTrendLabel, keywordCompetitionSummary, marketSizeSparklinePoints, marketSizeTrendLabel } from "./marketSizeTrend";

function point(date: string, total: number | null): KeywordMarketSizePoint {
  return { date, total, perPage: 16, pages: 1 };
}

describe("marketSizeTrendLabel", () => {
  it("summarises the change between the first and last known totals", () => {
    const label = marketSizeTrendLabel([
      point("2026-11-01", 18000),
      point("2026-11-02", null),
      point("2026-11-03", 20000)
    ]);
    expect(label).toBe("近 2 天 +11.1%（18,000 → 20,000）");
  });

  it("renders a negative change and skips unobservable days", () => {
    expect(marketSizeTrendLabel([point("2026-11-01", 20000), point("2026-11-02", 15000)])).toBe(
      "近 2 天 -25.0%（20,000 → 15,000）"
    );
  });

  it("needs at least two known totals", () => {
    expect(marketSizeTrendLabel([])).toBeNull();
    expect(marketSizeTrendLabel([point("2026-11-01", 20000)])).toBeNull();
    expect(marketSizeTrendLabel([point("2026-11-01", null), point("2026-11-02", null)])).toBeNull();
  });
});

describe("marketSizeSparklinePoints", () => {
  it("scales points to the min/max range", () => {
    const coords = marketSizeSparklinePoints(
      [point("2026-11-01", 10000), point("2026-11-02", 20000), point("2026-11-03", 15000)],
      100,
      20
    );
    expect(coords).toBe("0,20 50,0 100,10");
  });

  it("flattens a single point and tolerates empty input", () => {
    expect(marketSizeSparklinePoints([point("2026-11-01", 12000)], 100, 20)).toBe("0,10 100,10");
    expect(marketSizeSparklinePoints([], 100, 20)).toBe("");
  });
});

describe("keywordCompetitionSummary", () => {
  it("summarises ads, badges and coupons for the newest day", () => {
    const summary = keywordCompetitionSummary([
      { cardCount: 16, sponsoredCount: 4, badgeCount: 1, couponCount: 0 },
      { cardCount: 16, sponsoredCount: 8, badgeCount: 3, couponCount: 2 }
    ]);
    expect(summary?.label).toBe("广告 8/16（50%）· 徽章 3 · 券 2");
    expect(summary?.title).toContain("8 个广告位");
  });

  it("returns null without competition points", () => {
    expect(keywordCompetitionSummary([])).toBeNull();
    expect(keywordCompetitionSummary([{ cardCount: 0, sponsoredCount: 0, badgeCount: 0, couponCount: 0 }])).toBeNull();
  });
});

describe("competitionTrendLabel", () => {
  it("compares the first and newest ads share", () => {
    const trend = competitionTrendLabel([
      { cardCount: 16, sponsoredCount: 4 },
      { cardCount: 0, sponsoredCount: 0 },
      { cardCount: 16, sponsoredCount: 8 }
    ]);
    expect(trend?.label).toBe("广告占比 25% → 50%（+25pt）");
    expect(trend?.title).toContain("最新一天 50%");
  });

  it("returns null without enough or without change", () => {
    expect(competitionTrendLabel([])).toBeNull();
    expect(competitionTrendLabel([{ cardCount: 16, sponsoredCount: 8 }])).toBeNull();
    expect(competitionTrendLabel([
      { cardCount: 16, sponsoredCount: 8 },
      { cardCount: 16, sponsoredCount: 8 }
    ])).toBeNull();
  });
});
