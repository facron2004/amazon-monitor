import { describe, expect, it } from "vitest";
import type { ProductPriceHistory } from "@amazon-monitor/shared";
import {
  DEFAULT_PRICE_HISTORY_WINDOW,
  MAX_PRICE_TIMELINE_CHART_POINTS,
  PRICE_HISTORY_WINDOW_OPTIONS,
  buildProductPriceTimelineChartOption,
  filterPriceHistoryWindow,
  getProductPriceTimelinePoints,
  getProductPriceTimelineSummary
} from "./actionCenterPriceTimeline";

interface PriceTimelineChartOption {
  xAxis: { data: string[] };
  yAxis: Array<{ name: string }>;
  series: Array<{
    name: string;
    data: Array<number | null>;
    markPoint?: { data: Array<{ value: string | null; coord: Array<string | number | null> }> };
  }>;
}

describe("action center price timeline", () => {
  it("sorts rows, uses effective price, and summarizes latest movement", () => {
    const rows = [
      priceRow("2026-06-20", 199, 179, 120, 8, "Save $20", null),
      priceRow("2026-06-18", 209, null, 100, null, null, null),
      priceRow("2026-06-19", 209, 189, 112, 12, null, "Limited Time Deal")
    ];

    expect(getProductPriceTimelinePoints(rows)).toEqual([
      {
        date: "2026-06-18",
        currentPrice: 209,
        effectivePrice: 209,
        reviewCount: 100,
        reviewCountChange: null,
        promoLabel: null
      },
      {
        date: "2026-06-19",
        currentPrice: 209,
        effectivePrice: 189,
        reviewCount: 112,
        reviewCountChange: 12,
        promoLabel: "Limited Time Deal"
      },
      {
        date: "2026-06-20",
        currentPrice: 199,
        effectivePrice: 179,
        reviewCount: 120,
        reviewCountChange: 8,
        promoLabel: "Save $20"
      }
    ]);
    expect(getProductPriceTimelineSummary(rows)).toMatchObject({
      latestDate: "2026-06-20",
      latestCurrentPrice: 199,
      latestEffectivePrice: 179,
      latestReviewCount: 120,
      reviewDelta: 8,
      effectivePriceDelta: -10,
      lowestEffectivePrice: 179,
      promoDayCount: 2,
      pointCount: 3,
      tone: "success",
      label: "Down $10.00"
    });
  });

  it("builds a price plus review chart with promo markers", () => {
    const option = buildProductPriceTimelineChartOption([
      priceRow("2026-06-18", 209, null, 100, null, null, null),
      priceRow("2026-06-19", 209, 189, 112, 12, null, "Limited Time Deal")
    ]) as PriceTimelineChartOption;

    expect(option.xAxis.data).toEqual(["06-18", "06-19"]);
    expect(option.yAxis.map((axis) => axis.name)).toEqual(["Price", "Reviews"]);
    expect(option.series[0]?.name).toBe("Effective price");
    expect(option.series[0]?.data).toEqual([209, 189]);
    expect(option.series[1]?.data).toEqual([209, 209]);
    expect(option.series[2]?.data).toEqual([100, 112]);
    expect(option.series[0]?.markPoint?.data).toMatchObject([
      { value: "Limited Time Deal", coord: ["06-19", 189] }
    ]);
  });
});

describe("action center price timeline time span", () => {
  it("offers the 7/30/90/all spans and defaults to 30 days", () => {
    expect(PRICE_HISTORY_WINDOW_OPTIONS.map((option) => option.value)).toEqual(["7d", "30d", "90d", "all"]);
    expect(DEFAULT_PRICE_HISTORY_WINDOW).toBe("30d");
  });

  it("anchors the span on the latest collection day and drops older points", () => {
    const rows = [
      priceRow("2026-06-20", 199, 179, 120, 8, null, null),
      priceRow("2026-05-01", 219, null, 90, null, null, null),
      priceRow("2026-05-25", 209, null, 100, null, null, null),
      priceRow("2026-06-10", 189, null, 110, null, null, null),
      priceRow("2026-06-19", 209, 189, 112, 12, null, null)
    ];

    expect(windowDates(rows, "7d")).toEqual(["2026-06-19", "2026-06-20"]);
    expect(windowDates(rows, "30d")).toEqual(["2026-05-25", "2026-06-10", "2026-06-19", "2026-06-20"]);
    expect(windowDates(rows, "90d")).toHaveLength(5);
    expect(windowDates(rows, "all")).toEqual([
      "2026-05-01",
      "2026-05-25",
      "2026-06-10",
      "2026-06-19",
      "2026-06-20"
    ]);
    expect(filterPriceHistoryWindow([], "30d")).toEqual([]);
  });

  it("charts every point of a long span instead of a fixed 30 point slice", () => {
    const rows = Array.from({ length: 40 }, (_, index) =>
      priceRow(`2026-05-${String(index + 1).padStart(2, "0")}`, 100 + index, null, 10 + index, null, null, null)
    );
    const option = buildProductPriceTimelineChartOption(rows) as PriceTimelineChartOption;

    expect(option.xAxis.data).toHaveLength(40);
    expect(option.series[0]?.data).toHaveLength(40);
  });

  it("caps the chart at the readable point budget", () => {
    const rows = Array.from({ length: MAX_PRICE_TIMELINE_CHART_POINTS + 20 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 0, 1) + index * 86_400_000).toISOString().slice(0, 10);
      return priceRow(date, 100, null, 10, null, null, null);
    });
    const option = buildProductPriceTimelineChartOption(rows) as PriceTimelineChartOption;

    expect(option.xAxis.data).toHaveLength(MAX_PRICE_TIMELINE_CHART_POINTS);
  });
});

function windowDates(rows: ProductPriceHistory[], windowKey: Parameters<typeof filterPriceHistoryWindow>[1]): string[] {
  return filterPriceHistoryWindow(rows, windowKey).map((row) => row.snapshotDate);
}

function priceRow(
  snapshotDate: string,
  currentPrice: number | null,
  finalEstimatedPrice: number | null,
  reviewCount: number | null,
  reviewCountChange: number | null,
  couponText: string | null,
  dealBadge: string | null
): ProductPriceHistory {
  return {
    snapshotDate,
    categoryId: 1,
    categoryName: "Ice Makers",
    marketplace: "amazon.com",
    asin: "B0PRICE001",
    brand: "Acme",
    title: "Acme Ice Maker",
    currentPrice,
    reviewCount,
    previousReviewCount: null,
    reviewCountChange,
    iceType: null,
    couponText,
    couponValue: null,
    couponRate: null,
    dealBadge,
    finalEstimatedPrice,
    t30LowPrice: null,
    t60LowPrice: null,
    t90LowPrice: null,
    monitoringLowPrice: null
  };
}
