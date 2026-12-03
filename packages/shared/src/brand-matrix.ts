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
      const ratings = today
        .map((item) => item.rating)
        .filter((rating): rating is number => typeof rating === "number" && Number.isFinite(rating) && rating > 0);
      const avgRating = ratings.length
        ? Math.round((ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length) * 100) / 100
        : null;
      const reviewCounts = today
        .map((item) => item.reviewCount)
        .filter((count): count is number => typeof count === "number" && Number.isFinite(count) && count >= 0);
      const avgReviewCount = reviewCounts.length
        ? Math.round(reviewCounts.reduce((sum, count) => sum + count, 0) / reviewCounts.length)
        : null;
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
        avgRating,
        avgReviewCount,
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

export interface BrandPriceQualityOpportunity {
  brand: string;
  avgPrice: number;
  avgRating: number;
  avgReviewCount: number | null;
}

/**
 * Brands that sit below the category median price while still rating well.
 *
 * These are the listings where a competitor with a stronger brand or better
 * content could win share without entering a price war; a very low rating at a
 * low price is a weakness, not an opportunity, so a rating floor applies.
 */
export function findBrandPriceQualityOpportunities(
  snapshots: readonly BrandMatrixSnapshot[],
  options: { ratingFloor?: number; minProducts?: number; limit?: number } = {}
): BrandPriceQualityOpportunity[] {
  const ratingFloor = options.ratingFloor ?? 4.4;
  const minProducts = options.minProducts ?? 3;
  const limit = options.limit ?? 5;

  const eligible = snapshots.filter(
    (snapshot) =>
      typeof snapshot.avgPrice === "number" &&
      Number.isFinite(snapshot.avgPrice) &&
      typeof snapshot.avgRating === "number" &&
      Number.isFinite(snapshot.avgRating) &&
      snapshot.productCountTop100 >= minProducts
  );
  if (eligible.length === 0) return [];

  const prices = eligible.map((snapshot) => snapshot.avgPrice as number).sort((left, right) => left - right);
  const middle = Math.floor(prices.length / 2);
  const medianPrice = prices.length % 2 === 1 ? prices[middle] : (prices[middle - 1] + prices[middle]) / 2;

  return eligible
    .filter((snapshot) => (snapshot.avgPrice as number) <= medianPrice && (snapshot.avgRating as number) >= ratingFloor)
    .map((snapshot) => ({
      brand: snapshot.brand,
      avgPrice: snapshot.avgPrice as number,
      avgRating: snapshot.avgRating as number,
      avgReviewCount: typeof snapshot.avgReviewCount === "number" ? snapshot.avgReviewCount : null
    }))
    .sort((left, right) => right.avgRating - left.avgRating || left.avgPrice - right.avgPrice)
    .slice(0, limit);
}

export interface BrandQuadrantSummary {
  /** Median price/rating of the eligible brands (null without evidence). */
  medianPrice: number | null;
  medianRating: number | null;
  priceHighRatingHigh: number;
  priceHighRatingLow: number;
  priceLowRatingHigh: number;
  priceLowRatingLow: number;
  total: number;
}

/**
 * Split brands into price/quality quadrants around the category medians.
 *
 * "High" price means above the median of brands that reported both price and
 * rating; "high" rating means at or above the median rating. The quadrant counts
 * show whether the category is crowded with premium-quality incumbents or has a
 * long tail of cheap, low-rated listings.
 */
export interface BrandQuadrantStat {
  count: number;
  avgPrice: number | null;
  avgRating: number | null;
}

export interface BrandQuadrantLists {
  medianPrice: number | null;
  medianRating: number | null;
  highPriceHighRating: string[];
  highPriceLowRating: string[];
  lowPriceHighRating: string[];
  lowPriceLowRating: string[];
  /** Per-quadrant aggregates for UI subtitles. */
  stats: {
    highPriceHighRating: BrandQuadrantStat;
    highPriceLowRating: BrandQuadrantStat;
    lowPriceHighRating: BrandQuadrantStat;
    lowPriceLowRating: BrandQuadrantStat;
  };
}

function medianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Bucket brands into price/quality quadrants around the category medians and
 * keep their names. `summarizeBrandQuadrants` is the count-only projection used
 * by the report; the UI/API need names to render the four cards.
 */
export function classifyBrandQuadrants(
  snapshots: readonly BrandMatrixSnapshot[],
  options: { minProducts?: number } = {}
): BrandQuadrantLists {
  const minProducts = options.minProducts ?? 3;
  const eligible = snapshots.filter(
    (snapshot) =>
      typeof snapshot.avgPrice === "number" &&
      Number.isFinite(snapshot.avgPrice) &&
      typeof snapshot.avgRating === "number" &&
      Number.isFinite(snapshot.avgRating) &&
      snapshot.productCountTop100 >= minProducts
  );
  const medianPrice = medianOf(eligible.map((snapshot) => snapshot.avgPrice as number));
  const medianRating = medianOf(eligible.map((snapshot) => snapshot.avgRating as number));
  const emptyStat = (): BrandQuadrantStat => ({ count: 0, avgPrice: null, avgRating: null });
  const result: BrandQuadrantLists = {
    medianPrice,
    medianRating,
    highPriceHighRating: [],
    highPriceLowRating: [],
    lowPriceHighRating: [],
    lowPriceLowRating: [],
    stats: {
      highPriceHighRating: emptyStat(),
      highPriceLowRating: emptyStat(),
      lowPriceHighRating: emptyStat(),
      lowPriceLowRating: emptyStat()
    }
  };
  if (medianPrice === null || medianRating === null) return result;

  const accumulate = (stat: BrandQuadrantStat, price: number, rating: number): void => {
    const previousCount = stat.count;
    const previousPriceTotal = (stat.avgPrice ?? 0) * previousCount;
    const previousRatingTotal = (stat.avgRating ?? 0) * previousCount;
    stat.count = previousCount + 1;
    stat.avgPrice = Math.round(((previousPriceTotal + price) / stat.count) * 100) / 100;
    stat.avgRating = Math.round(((previousRatingTotal + rating) / stat.count) * 100) / 100;
  };

  for (const snapshot of eligible) {
    const price = snapshot.avgPrice as number;
    const rating = snapshot.avgRating as number;
    const priceHigh = price > medianPrice;
    const ratingHigh = rating >= medianRating;
    if (priceHigh && ratingHigh) {
      result.highPriceHighRating.push(snapshot.brand);
      accumulate(result.stats.highPriceHighRating, price, rating);
    } else if (priceHigh) {
      result.highPriceLowRating.push(snapshot.brand);
      accumulate(result.stats.highPriceLowRating, price, rating);
    } else if (ratingHigh) {
      result.lowPriceHighRating.push(snapshot.brand);
      accumulate(result.stats.lowPriceHighRating, price, rating);
    } else {
      result.lowPriceLowRating.push(snapshot.brand);
      accumulate(result.stats.lowPriceLowRating, price, rating);
    }
  }
  return result;
}

export function summarizeBrandQuadrants(
  snapshots: readonly BrandMatrixSnapshot[],
  options: { minProducts?: number } = {}
): BrandQuadrantSummary {
  const lists = classifyBrandQuadrants(snapshots, options);
  return {
    medianPrice: lists.medianPrice,
    medianRating: lists.medianRating,
    priceHighRatingHigh: lists.highPriceHighRating.length,
    priceHighRatingLow: lists.highPriceLowRating.length,
    priceLowRatingHigh: lists.lowPriceHighRating.length,
    priceLowRatingLow: lists.lowPriceLowRating.length,
    total:
      lists.highPriceHighRating.length +
      lists.highPriceLowRating.length +
      lists.lowPriceHighRating.length +
      lists.lowPriceLowRating.length
  };
}
