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

/**
 * One-line competition mix of the newest SERP day: how much of the page is paid
 * placement, how many listings carry a badge or a coupon.
 */
export function keywordCompetitionSummary(
  points: readonly { cardCount: number; sponsoredCount: number; badgeCount: number; couponCount: number }[]
): { label: string; title: string } | null {
  const latest = points[points.length - 1];
  if (!latest || latest.cardCount <= 0) return null;
  const adsRate = Math.round((latest.sponsoredCount / latest.cardCount) * 100);
  return {
    label: `广告 ${latest.sponsoredCount}/${latest.cardCount}（${adsRate}%）· 徽章 ${latest.badgeCount} · 券 ${latest.couponCount}`,
    title: `最新一次 SERP：${latest.cardCount} 个结果中 ${latest.sponsoredCount} 个广告位，`
      + `${latest.badgeCount} 个带徽章（Amazon's Choice/Best Seller 等），${latest.couponCount} 个带优惠券`
  };
}

/** First vs newest ads-share of the window ("广告占比 45% → 50%（+5pt）"). */
export function competitionTrendLabel(
  points: readonly { cardCount: number; sponsoredCount: number }[]
): { label: string; title: string } | null {
  const known = points.filter((point) => point.cardCount > 0);
  if (known.length < 2) return null;
  const shareOf = (point: { cardCount: number; sponsoredCount: number }) =>
    Math.round((point.sponsoredCount / point.cardCount) * 100);
  const first = shareOf(known[0]);
  const last = shareOf(known[known.length - 1]);
  if (first === last) return null;
  const delta = last - first;
  return {
    label: `广告占比 ${first}% → ${last}%（${delta >= 0 ? "+" : ""}${delta}pt）`,
    title: `窗口内首个有快照日广告占比 ${first}%，最新一天 ${last}%`
  };
}
