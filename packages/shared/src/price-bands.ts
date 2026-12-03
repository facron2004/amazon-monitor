import type { NullableNumber } from "./types.js";

export interface PriceBandBucket {
  label: string;
  count: number;
}

const DEFAULT_BOUNDARIES = [50, 100, 200, 500];

function formatBoundary(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/**
 * Bucket collected prices into ascending bands ("$0-50", "$50-100", ...).
 *
 * Products without an observed price are ignored: a low-priced bucket is only
 * meaningful if it counts real observations. Empty buckets are dropped so the
 * report line stays short.
 */
export function summarizePriceBands(
  prices: readonly NullableNumber[],
  boundaries: readonly number[] = DEFAULT_BOUNDARIES
): PriceBandBucket[] {
  const edges = [...boundaries]
    .filter((value) => Number.isFinite(value) && value > 0)
    .sort((left, right) => left - right);
  const sortedPrices = prices.filter(
    (price): price is number => typeof price === "number" && Number.isFinite(price) && price >= 0
  );
  if (sortedPrices.length === 0) return [];

  const buckets = new Map<string, number>();
  for (const price of sortedPrices) {
    const index = edges.findIndex((edge) => price < edge);
    const label = index === -1
      ? `$${formatBoundary(edges[edges.length - 1] ?? 0)}+`
      : index === 0
        ? `$0-${formatBoundary(edges[0])}`
        : `$${formatBoundary(edges[index - 1])}-${formatBoundary(edges[index])}`;
    buckets.set(label, (buckets.get(label) ?? 0) + 1);
  }

  return edges
    .map((edge, index) => {
      const label = index === 0 ? `$0-${formatBoundary(edge)}` : `$${formatBoundary(edges[index - 1])}-${formatBoundary(edge)}`;
      return { label, count: buckets.get(label) ?? 0 };
    })
    .concat(
      edges.length > 0
        ? [{ label: `$${formatBoundary(edges[edges.length - 1])}+`, count: buckets.get(`$${formatBoundary(edges[edges.length - 1])}+`) ?? 0 }]
        : []
    )
    .filter((bucket) => bucket.count > 0);
}

export interface PricePercentiles {
  p25: number | null;
  p50: number | null;
  p75: number | null;
}

/** Linear-interpolated percentiles of observed prices (null entries ignored). */
export function summarizePricePercentiles(prices: readonly NullableNumber[]): PricePercentiles {
  const observed = prices
    .filter((price): price is number => typeof price === "number" && Number.isFinite(price) && price >= 0)
    .sort((left, right) => left - right);
  if (observed.length === 0) return { p25: null, p50: null, p75: null };
  const quantile = (value: number): number => {
    const position = (observed.length - 1) * value;
    const lower = Math.floor(position);
    const upper = Math.ceil(position);
    if (lower === upper) return observed[lower];
    const weight = position - lower;
    return observed[lower] * (1 - weight) + observed[upper] * weight;
  };
  return {
    p25: Math.round(quantile(0.25) * 100) / 100,
    p50: Math.round(quantile(0.5) * 100) / 100,
    p75: Math.round(quantile(0.75) * 100) / 100
  };
}
