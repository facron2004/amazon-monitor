import type { KeywordMarketSizePoint } from "@amazon-monitor/shared";
import { formatCount } from "./formatters-numbers";

/**
 * Label for the market-size trend, e.g. `近 8 天 +11.1%（18,000 → 20,000）`.
 * Returns null when fewer than two days carry a printed total.
 */
export function marketSizeTrendLabel(points: KeywordMarketSizePoint[]): string | null {
  const known = points.filter((point) => typeof point.total === "number" && point.total > 0);
  if (known.length < 2) {
    return null;
  }
  const first = known[0].total as number;
  const last = known[known.length - 1].total as number;
  const rate = (last - first) / first;
  const sign = rate > 0 ? "+" : rate < 0 ? "-" : "";
  const percent = Math.abs(rate * 100).toFixed(1);
  return `近 ${known.length} 天 ${sign}${percent}%（${formatCount(first)} → ${formatCount(last)}）`;
}

/**
 * Polyline coordinates for a tiny SVG sparkline. Points are scaled to the
 * min/max of the known totals; with one value the line stays flat mid-height.
 */
export function marketSizeSparklinePoints(points: KeywordMarketSizePoint[], width: number, height: number): string {
  const known = points.filter((point): point is KeywordMarketSizePoint & { total: number } => typeof point.total === "number");
  if (known.length === 0 || width <= 0 || height <= 0) {
    return "";
  }
  if (known.length === 1) {
    return `0,${height / 2} ${width},${height / 2}`;
  }
  const totals = known.map((point) => point.total);
  const min = Math.min(...totals);
  const max = Math.max(...totals);
  const span = max - min || 1;
  const step = width / (known.length - 1);
  return known
    .map((point, index) => {
      const y = height - ((point.total - min) / span) * height;
      return `${Math.round(index * step * 10) / 10},${Math.round(y * 10) / 10}`;
    })
    .join(" ");
}
