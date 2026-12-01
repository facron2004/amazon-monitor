import { describe, expect, it } from "vitest";
import type { KeywordMarketSizePoint } from "@amazon-monitor/shared";
import { marketSizeSparklinePoints, marketSizeTrendLabel } from "./marketSizeTrend";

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
