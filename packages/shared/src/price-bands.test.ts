import { describe, expect, it } from "vitest";
import { summarizePriceBands, summarizePricePercentiles } from "./price-bands.js";

describe("summarizePriceBands", () => {
  it("buckets observed prices into ascending bands and drops empty ones", () => {
    expect(summarizePriceBands([12, 49, 50, 99.99, 120, 200, 640])).toEqual([
      { label: "$0-50", count: 2 },
      { label: "$50-100", count: 2 },
      { label: "$100-200", count: 1 },
      { label: "$200-500", count: 1 },
      { label: "$500+", count: 1 }
    ]);
  });

  it("ignores missing or invalid prices", () => {
    expect(summarizePriceBands([null, undefined, Number.NaN, -1])).toEqual([]);
    expect(summarizePriceBands([25, null, undefined])).toEqual([{ label: "$0-50", count: 1 }]);
  });

  it("supports custom boundaries", () => {
    expect(summarizePriceBands([10, 30, 60], [25, 50])).toEqual([
      { label: "$0-25", count: 1 },
      { label: "$25-50", count: 1 },
      { label: "$50+", count: 1 }
    ]);
  });
});

describe("summarizePricePercentiles", () => {
  it("interpolates quartiles of observed prices", () => {
    expect(summarizePricePercentiles([40, 60, 80, 100, 200])).toEqual({ p25: 60, p50: 80, p75: 100 });
    expect(summarizePricePercentiles([10, 20])).toEqual({ p25: 12.5, p50: 15, p75: 17.5 });
  });

  it("ignores missing prices", () => {
    expect(summarizePricePercentiles([null, undefined, Number.NaN])).toEqual({ p25: null, p50: null, p75: null });
  });
});
