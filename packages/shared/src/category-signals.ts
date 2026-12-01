import type { AlertLevel, BestsellerRankSnapshot, CategorySignalInput, CategorySignalLog, CategorySignalType } from "./types.js";
import { computeBrandConcentration } from "./brand-concentration.js";
import { roundCurrency } from "./report-formatters.js";

export function analyzeCategorySignals(input: CategorySignalInput): CategorySignalLog[] {
  const todayByAsin = new Map(input.today.map((item) => [item.asin, item]));
  const yesterdayByAsin = new Map(input.yesterday.map((item) => [item.asin, item]));
  const signals: CategorySignalLog[] = [];

  const pushSignal = (
    signalType: CategorySignalType,
    level: AlertLevel,
    item: BestsellerRankSnapshot,
    previous: BestsellerRankSnapshot | null,
    content: string
  ) => {
    signals.push({
      signalDate: input.date,
      categoryId: input.category.id,
      categoryName: input.category.name,
      marketplace: input.category.marketplace,
      signalType,
      alertLevel: level,
      asin: item.asin,
      brand: item.brand,
      title: item.title,
      rank: item.rank,
      previousRank: previous?.rank ?? null,
      price: item.currentPrice,
      previousPrice: previous?.currentPrice ?? null,
      content
    });
  };

  for (const item of input.today) {
    const previous = yesterdayByAsin.get(item.asin) ?? null;
    if (!previous) {
      const topSignal = item.rank <= 20 ? "new_top_20" : item.rank <= 50 ? "new_top_50" : "new_top_100";
      // A young listing that already ranks is a much stronger threat than an
      // established one making the same move: it is still ramping up. The age
      // comes from the detail page's "date first available", so this only fires
      // when that detail pass actually read the field.
      const ageDays = listingAgeDays(item.dateFirstAvailable, input.date);
      const youngListing = ageDays !== null && ageDays <= NEW_ENTRY_YOUNG_LISTING_DAYS;
      const ageNote = youngListing
        ? ` Listing is only ${ageDays} days old (first available ${item.dateFirstAvailable}).`
        : "";
      const level: AlertLevel = youngListing || item.rank <= 20 ? "high" : item.rank <= 50 ? "medium" : "low";
      pushSignal(
        topSignal,
        level,
        item,
        null,
        `${item.asin} first entered ${input.category.name} Top ${topBoundary(item.rank)} at #${item.rank}.${ageNote}`
      );
      if (item.rank <= 50) {
        pushSignal(
          "new_product_breakout",
          "high",
          item,
          null,
          `${item.asin} is a new breakout product in ${input.category.name}, entering at #${item.rank}.${ageNote}`
        );
      }
      continue;
    }

    const rankDelta = previous.rank - item.rank;
    if (rankDelta >= 20) {
      pushSignal("major_rank_up", item.rank <= 20 ? "high" : "medium", item, previous, `${item.asin} moved up ${rankDelta} places to #${item.rank}.`);
    }
    if (rankDelta <= -20) {
      pushSignal("major_rank_down", "medium", item, previous, `${item.asin} moved down ${Math.abs(rankDelta)} places to #${item.rank}.`);
    }
    if (previous.rank > 20 && item.rank <= 20) {
      pushSignal("new_top_20", "high", item, previous, `${item.asin} entered Top 20, moving from #${previous.rank} to #${item.rank}.`);
    } else if (previous.rank > 50 && item.rank <= 50) {
      pushSignal("new_top_50", "medium", item, previous, `${item.asin} entered Top 50, moving from #${previous.rank} to #${item.rank}.`);
    }

    if (previous.currentPrice !== null && item.currentPrice !== null) {
      const priceChangeRate = roundRate((item.currentPrice - previous.currentPrice) / previous.currentPrice);
      if (priceChangeRate <= -0.05) {
        pushSignal(
          "price_drop",
          "medium",
          item,
          previous,
          `${item.asin} price dropped from ${formatMoney(previous.currentPrice, item.currency)} to ${formatMoney(item.currentPrice, item.currency)}.`
        );
      }
    }
    if (!previous.couponText && item.couponText) {
      pushSignal("new_coupon", "medium", item, previous, `${item.asin} added coupon: ${item.couponText}.`);
    }
    if (!previous.dealBadge && item.dealBadge) {
      pushSignal("new_deal", "medium", item, previous, `${item.asin} added deal badge: ${item.dealBadge}.`);
    }
    // Merchandising badges are read from the product detail page, not the Best
    // Sellers card. Only compare them when BOTH days actually read the detail
    // page — otherwise "no badge today" is just "detail not collected", and a
    // dropped detail pass would emit a fake badge loss for every product.
    if (previous.detailCollectedAt && item.detailCollectedAt) {
      const previousBadge = previous.cardBadge ?? null;
      const currentBadge = item.cardBadge ?? null;
      if (!previousBadge && currentBadge) {
        pushSignal(
          "badge_gained",
          item.rank <= 20 ? "high" : "medium",
          item,
          previous,
          `${item.asin} gained merchandising badge: ${currentBadge}.`
        );
      } else if (previousBadge && !currentBadge) {
        pushSignal("badge_lost", "low", item, previous, `${item.asin} lost merchandising badge: ${previousBadge}.`);
      } else if (previousBadge && currentBadge && previousBadge !== currentBadge) {
        pushSignal(
          "badge_gained",
          item.rank <= 20 ? "high" : "medium",
          item,
          previous,
          `${item.asin} merchandising badge changed from ${previousBadge} to ${currentBadge}.`
        );
      }

      // Rating structure: the 5-star share says how the average is composed. A
      // drop from 90% to 70% five-star changes what a 4.5 rating means even though
      // the average itself may not have moved.
      const previousFiveStar = previous.ratingDistribution?.fiveStar;
      const currentFiveStar = item.ratingDistribution?.fiveStar;
      if (
        typeof previousFiveStar === "number" &&
        typeof currentFiveStar === "number" &&
        Math.abs(currentFiveStar - previousFiveStar) >= FIVE_STAR_SHARE_SHIFT_POINTS
      ) {
        const dropped = currentFiveStar < previousFiveStar;
        pushSignal(
          dropped ? "rating_share_down" : "rating_share_up",
          dropped && item.rank <= 20 ? "high" : "medium",
          item,
          previous,
          `${item.asin} 5-star share ${dropped ? "dropped" : "rose"} from ${previousFiveStar}% to ${currentFiveStar}%.`
        );
      }

      // Listing assets (A+ module / product video / brand story) are only visible
      // on the detail page and are the clearest "the competitor invested in this
      // listing" signal. Same provenance guard as the badge comparison: a day
      // without a detail pass must never read as "asset removed".
      const gainedAssets: string[] = [];
      if (previous.hasAplusContent === false && item.hasAplusContent === true) gainedAssets.push("A+ content");
      if (previous.hasVideo === false && item.hasVideo === true) gainedAssets.push("video");
      if (previous.hasBrandStory === false && item.hasBrandStory === true) gainedAssets.push("brand story");
      if (gainedAssets.length > 0) {
        pushSignal(
          "listing_asset_gained",
          item.rank <= 20 ? "high" : "medium",
          item,
          previous,
          `${item.asin} gained listing assets: ${gainedAssets.join(", ")}.`
        );
      }

      // Monthly-purchase social proof. Amazon publishes bucketed floors ("1K+",
      // "2K+", "5K+"), so require both a doubling and a meaningful absolute step
      // before calling it a surge — one bucket step alone is noise.
      const previousBought = previous.boughtInPastMonth ?? null;
      const currentBought = item.boughtInPastMonth ?? null;
      if (previousBought !== null && currentBought !== null && previousBought > 0) {
        const ratio = currentBought / previousBought;
        if (ratio >= PURCHASES_SURGE_RATIO && currentBought - previousBought >= PURCHASES_SURGE_MIN_DELTA) {
          pushSignal(
            "purchases_surge",
            item.rank <= 20 ? "high" : "medium",
            item,
            previous,
            `${item.asin} monthly purchases rose from ${previousBought}+ to ${currentBought}+.`
          );
        }
      }
    }
  }

  for (const previous of input.yesterday) {
    if (todayByAsin.has(previous.asin)) {
      continue;
    }
    const signalType = previous.rank <= 20 ? "dropped_top_20" : previous.rank <= 50 ? "dropped_top_50" : "dropped_top_100";
    signals.push({
      signalDate: input.date,
      categoryId: input.category.id,
      categoryName: input.category.name,
      marketplace: input.category.marketplace,
      signalType,
      alertLevel: previous.rank <= 20 ? "high" : "medium",
      asin: previous.asin,
      brand: previous.brand,
      title: previous.title,
      rank: null,
      previousRank: previous.rank,
      price: null,
      previousPrice: previous.currentPrice,
      content: `${previous.asin} dropped from ${input.category.name} Top ${topBoundary(previous.rank)} after ranking #${previous.rank}.`
    });
  }

  // Brand concentration jump: a page-level signal (no single ASIN owns it), so the
  // entry carries the two CR3 values in its content instead of rank/price fields.
  const top20Cr3 = (snapshotItems: BestsellerRankSnapshot[]): number | null =>
    computeBrandConcentration(snapshotItems.map((item) => ({ brand: item.brand, rank: item.rank })), [20])[0].cr3;
  const todayCr3 = top20Cr3(input.today);
  const yesterdayCr3 = input.yesterday.length > 0 ? top20Cr3(input.yesterday) : null;
  const concentrationThreshold = input.brandConcentrationThresholdPoints ?? 10;
  if (todayCr3 !== null && yesterdayCr3 !== null && todayCr3 - yesterdayCr3 >= concentrationThreshold) {
    const delta = todayCr3 - yesterdayCr3;
    signals.push({
      signalDate: input.date,
      categoryId: input.category.id,
      categoryName: input.category.name,
      marketplace: input.category.marketplace,
      signalType: "brand_concentration_surge",
      alertLevel: delta >= concentrationThreshold * 2 ? "high" : "medium",
      asin: null,
      brand: null,
      title: null,
      rank: null,
      previousRank: null,
      price: null,
      previousPrice: null,
      content: `Top20 品牌集中度 CR3 ${todayCr3}%（前一日 ${yesterdayCr3}%，+${delta}pt）：头部品牌正在挤压货架`
    });
  }

  return signals.sort((a, b) => {
    const levelScore: Record<AlertLevel, number> = { critical: 4, high: 3, medium: 2, low: 1 };
    if (levelScore[b.alertLevel] !== levelScore[a.alertLevel]) return levelScore[b.alertLevel] - levelScore[a.alertLevel];
    return (a.rank ?? 9999) - (b.rank ?? 9999);
  });
}

function topBoundary(rank: number): number {
  if (rank <= 20) return 20;
  if (rank <= 50) return 50;
  return 100;
}

/** Absolute 5-star share move (percentage points) that counts as a rating shift. */
const FIVE_STAR_SHARE_SHIFT_POINTS = 8;
/** Bucketed purchase floors move in steps; require both a ratio and an absolute step. */
const PURCHASES_SURGE_RATIO = 2;
const PURCHASES_SURGE_MIN_DELTA = 1000;

function formatMoney(value: number, currency = "$"): string {
  return `${currency}${roundCurrency(value).toFixed(2)}`;
}

function roundRate(value: number): number {
  return Math.round((value + Number.EPSILON) * 10000) / 10000;
}

/** Age of a listing in days, from the detail page's "date first available". */
const NEW_ENTRY_YOUNG_LISTING_DAYS = 90;

function listingAgeDays(dateFirstAvailable: string | null | undefined, signalDate: string): number | null {
  if (!dateFirstAvailable) {
    return null;
  }
  const first = Date.parse(`${dateFirstAvailable}T00:00:00.000Z`);
  const day = Date.parse(`${signalDate}T00:00:00.000Z`);
  if (!Number.isFinite(first) || !Number.isFinite(day)) {
    return null;
  }
  const diff = Math.round((day - first) / 86_400_000);
  return diff >= 0 ? diff : null;
}
