import type { BestsellerRankSnapshot, BrandMatrixInput, BrandMatrixSnapshot } from "./types.js";
import { roundCurrency } from "./report-formatters.js";

export function buildBrandMatrixSnapshots(input: BrandMatrixInput): BrandMatrixSnapshot[] {
  const todayByAsin = new Map(input.today.map((item) => [item.asin, item]));
  const yesterdayByAsin = new Map(input.yesterday.map((item) => [item.asin, item]));

  const todayByBrand = groupByNormalizedBrand(input.today);
  const yesterdayByBrand = groupByNormalizedBrand(input.yesterday);

  return Array.from(new Set([...todayByBrand.keys(), ...yesterdayByBrand.keys()]))
    .map((brandKey) => {
      const todayGroup = todayByBrand.get(brandKey);
      const yesterdayGroup = yesterdayByBrand.get(brandKey);
      const today = (todayGroup?.items ?? []).sort((a, b) => a.rank - b.rank);
      const yesterday = yesterdayGroup?.items ?? [];
      const ranked = today.map((item) => item.rank);
      const averageRank = ranked.length ? roundCurrency(ranked.reduce((sum, rank) => sum + rank, 0) / ranked.length) : null;

      let rankUpCount = 0;
      let rankDownCount = 0;
      let priceDownCount = 0;
      for (const item of today) {
        const previous = yesterdayByAsin.get(item.asin);
        if (previous) {
          if (previous.rank > item.rank) rankUpCount++;
          if (previous.rank < item.rank) rankDownCount++;
          if (previous.currentPrice !== null && previous.currentPrice !== undefined && item.currentPrice !== null && item.currentPrice < previous.currentPrice) priceDownCount++;
        }
      }

      // Merchandising / sales-heat aggregates from the detail-page fields. A
      // brand whose listings are all "Amazon's Choice" behaves very differently
      // from one that only occupies rank slots, so the count belongs next to the
      // rank counts.
      const badgeCount = countBy(today, (item) => Boolean(item.cardBadge));
      const boughtInPastMonthTotal = today.reduce((sum, item) => {
        const bought = item.boughtInPastMonth ?? 0;
        return sum + (Number.isFinite(bought) && bought > 0 ? bought : 0);
      }, 0);
      const fiveStarShares = today
        .map((item) => item.ratingDistribution?.fiveStar)
        .filter((share): share is number => typeof share === "number" && Number.isFinite(share));
      const prices = today
        .map((item) => item.currentPrice)
        .filter((price): price is number => typeof price === "number" && Number.isFinite(price));
      const avgPrice = prices.length ? roundCurrency(prices.reduce((sum, price) => sum + price, 0) / prices.length) : null;
      const minPrice = prices.length ? Math.min(...prices) : null;
      const maxPrice = prices.length ? Math.max(...prices) : null;

      const fiveStarShareAvg = fiveStarShares.length
        ? Math.round((fiveStarShares.reduce((sum, share) => sum + share, 0) / fiveStarShares.length) * 10) / 10
        : null;

      return {
        categoryId: input.category.id,
        categoryName: input.category.name,
        marketplace: input.category.marketplace,
        snapshotDate: input.date,
        brand: todayGroup?.displayName ?? yesterdayGroup?.displayName ?? "Unknown",
        productCountTop100: countBy(today, (item) => item.rank <= 100),
        productCountTop50: countBy(today, (item) => item.rank <= 50),
        productCountTop20: countBy(today, (item) => item.rank <= 20),
        productCountTop10: countBy(today, (item) => item.rank <= 10),
        bestRank: ranked.length ? Math.min(...ranked) : null,
        averageRank,
        newEntryCount: countBy(today, (item) => !yesterdayByAsin.has(item.asin)),
        droppedCount: countBy(yesterday, (item) => !todayByAsin.has(item.asin)),
        rankUpCount,
        rankDownCount,
        priceDownCount,
        couponCount: countBy(today, (item) => Boolean(item.couponText || item.couponValue || item.couponRate)),
        dealCount: countBy(today, (item) => Boolean(item.dealBadge)),
        badgeCount,
        boughtInPastMonthTotal,
        fiveStarShareAvg,
        avgPrice,
        minPrice,
        maxPrice,
        topAsins: today.slice(0, 5).map((item) => item.asin)
      };
    })
    .sort((a, b) => {
      if (b.productCountTop20 !== a.productCountTop20) return b.productCountTop20 - a.productCountTop20;
      if (b.productCountTop50 !== a.productCountTop50) return b.productCountTop50 - a.productCountTop50;
      if (b.productCountTop100 !== a.productCountTop100) return b.productCountTop100 - a.productCountTop100;
      return (a.bestRank ?? 9999) - (b.bestRank ?? 9999);
    });
}

interface BrandGroup {
  displayName: string;
  displayRank: number;
  items: BestsellerRankSnapshot[];
}

function groupByNormalizedBrand(items: BestsellerRankSnapshot[]): Map<string, BrandGroup> {
  const map = new Map<string, BrandGroup>();
  for (const item of items) {
    const displayName = displayBrand(item.brand);
    const brandKey = normalizeBrandKey(displayName);
    const group = map.get(brandKey);
    if (group) {
      group.items.push(item);
      if (item.rank < group.displayRank) {
        group.displayName = displayName;
        group.displayRank = item.rank;
      }
    } else {
      map.set(brandKey, { displayName, displayRank: item.rank, items: [item] });
    }
  }
  return map;
}

function countBy<T>(items: T[], predicate: (item: T) => boolean): number {
  let count = 0;
  for (const item of items) {
    if (predicate(item)) count += 1;
  }
  return count;
}

function displayBrand(brand: string | null): string {
  return brand?.trim() || "Unknown";
}

function normalizeBrandKey(brand: string): string {
  return brand.toLocaleLowerCase();
}
