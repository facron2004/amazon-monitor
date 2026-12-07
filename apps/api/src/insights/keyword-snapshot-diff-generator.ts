import type { InsightEvent, InsightEventInput, KeywordMonitor, SerpSnapshot } from "@amazon-monitor/shared";
import { adsPressureEvidence } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { inferAttribution } from "./attribution-engine.js";
import { loadInsightProductLookups, type InsightBuildContext } from "./insight-build-context.js";
import { buildInsightEvent, priceRate, rankDelta } from "./insight-event-builder.js";
import {
  buildSnapshotDiffEvents,
  snapshotDiffEventKey,
  type SnapshotDiffProduct
} from "./snapshot-diff-events.js";

function keywordSnapshotDiffMatchKey(asin: string | null, eventType: InsightEvent["eventType"]): string {
  return `${asin}|${eventType}`;
}

export function generateKeywordSnapshotDiffEvents(
  store: Store,
  keyword: KeywordMonitor,
  date: string,
  snapshots: SerpSnapshot[],
  previousSnapshots: SerpSnapshot[],
  competition?: {
    cardCount: number;
    sponsoredCount: number;
    previousAdsShare: number | null;
    recentShares?: number[];
    thresholdPoints?: number;
  } | null
): InsightEvent[] {
  const previousByAsin = new Map(previousSnapshots.map((snapshot) => [snapshot.asin, snapshot]));
  const comparableSnapshots = snapshots.filter((snapshot) => previousByAsin.has(snapshot.asin));
  if (comparableSnapshots.length === 0) return [];

  const asins = [...new Set(comparableSnapshots.map((snapshot) => snapshot.asin))];
  const context: InsightBuildContext = {
    date,
    category: null,
    keyword,
    brandByName: new Map(),
    brandTop100ShareChangeByName: new Map(),
    coreCompetitorRising3DaysByAsin: new Set(),
    ...loadInsightProductLookups(store, keyword.orgId, asins)
  };
  const inputs = comparableSnapshots.flatMap((snapshot) => {
    const previous = previousByAsin.get(snapshot.asin)!;
    return [
      ...buildSnapshotDiffEvents(context, toSnapshotDiffProduct(snapshot), toSnapshotDiffProduct(previous)),
      ...buildKeywordMerchandisingEvents(context, snapshot, previous)
    ];
  });
  const changedAsins = new Set(inputs.flatMap((input) => input.asin ? [input.asin] : []));
  const eventTypes = [...new Set(inputs.map((input) => input.eventType))];
  const matches = new Map<string, Pick<InsightEvent, "id" | "categoryId">>();
  for (const candidate of store.findSnapshotDiffEventCandidates(keyword.orgId, date, [...changedAsins], eventTypes)) {
    const matchKey = keywordSnapshotDiffMatchKey(candidate.asin, candidate.eventType);
    if (!matches.has(matchKey)) matches.set(matchKey, candidate);
  }
  const generated = new Map<string, InsightEvent>();
  const writtenKeys = new Set<string>();
  const pending: { key: string; event: InsightEventInput }[] = [];

  function flushPending(): void {
    if (pending.length === 0) return;
    const written = store.upsertInsightEvents(pending.map(({ event }) => event));
    for (const [index, event] of written.entries()) {
      generated.set(pending[index].key, event);
    }
    pending.length = 0;
  }

  for (const input of inputs) {
    if (!input.asin) continue;
    const matchKey = keywordSnapshotDiffMatchKey(input.asin, input.eventType);
    let existing = matches.get(matchKey);
    if (writtenKeys.has(matchKey)) {
      // A repeated product can change the priority order after its previous write.
      flushPending();
      existing = store.findSnapshotDiffEventCandidates(keyword.orgId, date, [input.asin], [input.eventType])[0];
    }
    if (existing?.categoryId !== null && existing?.categoryId !== undefined) continue;
    pending.push({
      key: snapshotDiffEventKey(input) ?? input.id,
      event: { ...input, id: existing?.id ?? input.id, orgId: keyword.orgId }
    });
    writtenKeys.add(matchKey);
  }

  // Keyword-level ads pressure: paid placements crowding out the organic list is a
  // page-wide signal, so the event carries no ASIN (the report has the same numbers).
  const adsPressure = competition
    ? adsPressureEvidence({ ...competition, thresholdPoints: competition.thresholdPoints })
    : null;
  if (adsPressure) {
    const existingPressure = store.listInsightEvents({
      orgId: keyword.orgId,
      date,
      keywordId: keyword.id,
      eventType: "ADS_PRESSURE_RISING",
      limit: 1
    })[0];
    const pressureEvent = buildInsightEvent(context, {
      eventType: "ADS_PRESSURE_RISING",
      asin: null,
      brandName: null,
      title: null,
      productUrl: null,
      imageUrl: null,
      sourceEventKey: `ads_pressure:${keyword.keyword}`,
      sourceEventType: "ads_pressure_rising",
      currentRank: null,
      previousRank: null,
      rankChange: null,
      priceBefore: null,
      priceAfter: null,
      priceChangeRate: null,
      reviewCount: null,
      reviewCountBefore: null,
      reviewCountAfter: null,
      reviewCountChange: null,
      couponBefore: null,
      couponAfter: null,
      dealType: null,
      priceLowWindow: null,
      attributionTags: [],
      evidenceItems: adsPressure.evidenceItems,
      suggestedAction: adsPressure.suggestedAction,
      brand: null,
      competitor: null
    });
    if (adsPressure.escalating) {
      // A three-day climb is stronger evidence than a single-day jump.
      pressureEvent.eventLevel = "P1";
    }
    pending.push({
      key: pressureEvent.id,
      event: { ...pressureEvent, id: existingPressure?.id ?? pressureEvent.id, orgId: keyword.orgId }
    });
  }

  flushPending();
  return [...generated.values()];
}

/**
 * Badge / rating-mix / monthly-purchase changes seen on the keyword page.
 *
 * The values are detail-page reads backfilled into the SERP snapshot, so the
 * comparison only runs when BOTH days actually read the detail page — otherwise a
 * missed detail pass would look like "badge removed" / "purchases collapsed".
 */
function buildKeywordMerchandisingEvents(
  context: InsightBuildContext,
  snapshot: SerpSnapshot,
  previous: SerpSnapshot
): InsightEventInput[] {
  if (!snapshot.detailCollectedAt || !previous.detailCollectedAt) {
    return [];
  }
  const events: InsightEventInput[] = [];

  const badgeBefore = previous.cardBadge ?? null;
  const badgeAfter = snapshot.cardBadge ?? null;
  if (badgeBefore !== badgeAfter) {
    events.push(buildKeywordMerchandisingEvent(context, snapshot, previous, {
      eventType: "BADGE_CHANGED",
      sourceEventType: badgeAfter ? "badge_gained" : "badge_lost",
      evidenceItems: [badgeAfter ? `推荐位 ${badgeBefore ?? "无"} -> ${badgeAfter}` : `推荐位 ${badgeBefore} 已消失`],
      suggestedAction: "核对该 ASIN 的 Listing 质量与关键词排名，判断推荐位变化是否来自页面改动或竞品让位。",
      badgeBefore,
      badgeAfter
    }));
  }

  const fiveStarBefore = previous.ratingDistribution?.fiveStar ?? null;
  const fiveStarAfter = snapshot.ratingDistribution?.fiveStar ?? null;
  if (fiveStarBefore !== null && fiveStarAfter !== null && Math.abs(fiveStarAfter - fiveStarBefore) >= 8) {
    events.push(buildKeywordMerchandisingEvent(context, snapshot, previous, {
      eventType: "RATING_STRUCTURE_SHIFT",
      sourceEventType: fiveStarAfter < fiveStarBefore ? "rating_share_down" : "rating_share_up",
      evidenceItems: [`五星占比 ${fiveStarBefore}% -> ${fiveStarAfter}%`],
      suggestedAction: "检查评分分布与评论增长来源，确认是否为集中差评、补评或变体合并。",
      fiveStarShareBefore: fiveStarBefore,
      fiveStarShareAfter: fiveStarAfter
    }));
  }

  const boughtBefore = previous.boughtInPastMonth ?? null;
  const boughtAfter = snapshot.boughtInPastMonth ?? null;
  if (
    boughtBefore !== null &&
    boughtAfter !== null &&
    boughtBefore > 0 &&
    boughtAfter / boughtBefore >= 2 &&
    boughtAfter - boughtBefore >= 1000
  ) {
    events.push(buildKeywordMerchandisingEvent(context, snapshot, previous, {
      eventType: "PURCHASE_SURGE",
      sourceEventType: "purchases_surge",
      evidenceItems: [`月购 ${boughtBefore}+ -> ${boughtAfter}+`],
      suggestedAction: "检查价格、Coupon/Deal 与广告投放节奏，判断销量热度是否可持续。",
      boughtInPastMonthBefore: boughtBefore,
      boughtInPastMonthAfter: boughtAfter
    }));
  }

  const gainedAssets: string[] = [];
  if (previous.hasAplusContent === false && snapshot.hasAplusContent === true) gainedAssets.push("A+ 内容");
  if (previous.hasVideo === false && snapshot.hasVideo === true) gainedAssets.push("视频");
  if (previous.hasBrandStory === false && snapshot.hasBrandStory === true) gainedAssets.push("品牌故事");
  if (gainedAssets.length > 0) {
    events.push(buildKeywordMerchandisingEvent(context, snapshot, previous, {
      eventType: "LISTING_ASSET_UPGRADE",
      sourceEventType: "listing_asset_gained",
      evidenceItems: [`新增 Listing 资产：${gainedAssets.join("、")}`],
      suggestedAction: "拆解该竞品新增的 A+/视频/品牌故事内容，评估是否需要跟进详情页改版。"
    }));
  }

  return events;
}

interface KeywordMerchandisingDetails {
  eventType: "BADGE_CHANGED" | "RATING_STRUCTURE_SHIFT" | "PURCHASE_SURGE" | "LISTING_ASSET_UPGRADE";
  sourceEventType: string;
  evidenceItems: string[];
  suggestedAction: string;
  badgeBefore?: string | null;
  badgeAfter?: string | null;
  fiveStarShareBefore?: number | null;
  fiveStarShareAfter?: number | null;
  boughtInPastMonthBefore?: number | null;
  boughtInPastMonthAfter?: number | null;
}

function buildKeywordMerchandisingEvent(
  context: InsightBuildContext,
  snapshot: SerpSnapshot,
  previous: SerpSnapshot,
  details: KeywordMerchandisingDetails
): InsightEventInput {
  const currentRank = snapshot.organicRank ?? snapshot.absoluteRank;
  const previousRank = previous.organicRank ?? previous.absoluteRank;
  const attribution = inferAttribution({
    currentRank,
    previousRank,
    priceChangeRate: null,
    couponBefore: previous.couponText,
    couponAfter: snapshot.couponText,
    dealBefore: previous.dealBadge,
    dealAfter: snapshot.dealBadge,
    reviewCount: snapshot.reviewCount,
    reviewCountChange: null,
    medianReviewChange: null,
    daysListed: null,
    brandRisingCount: null,
    brandNewTop100Count: null
  });
  return buildInsightEvent(context, {
    eventType: details.eventType,
    asin: snapshot.asin,
    brandName: snapshot.brand,
    title: snapshot.title,
    productUrl: snapshot.productUrl,
    imageUrl: snapshot.imageUrl,
    sourceEventKey: `${details.sourceEventType}:${snapshot.asin}`,
    sourceEventType: details.sourceEventType,
    currentRank,
    previousRank,
    rankChange: rankDelta(previousRank, currentRank),
    priceBefore: previous.currentPrice,
    priceAfter: snapshot.currentPrice,
    priceChangeRate: priceRate(previous.currentPrice, snapshot.currentPrice),
    reviewCount: snapshot.reviewCount,
    reviewCountBefore: previous.reviewCount,
    reviewCountAfter: snapshot.reviewCount,
    reviewCountChange: nullableDelta(previous.reviewCount, snapshot.reviewCount),
    couponBefore: previous.couponText,
    couponAfter: snapshot.couponText,
    dealType: snapshot.dealBadge,
    badgeBefore: details.badgeBefore ?? null,
    badgeAfter: details.badgeAfter ?? null,
    fiveStarShareBefore: details.fiveStarShareBefore ?? null,
    fiveStarShareAfter: details.fiveStarShareAfter ?? null,
    boughtInPastMonthBefore: details.boughtInPastMonthBefore ?? null,
    boughtInPastMonthAfter: details.boughtInPastMonthAfter ?? null,
    priceLowWindow: null,
    attributionTags: attribution.tags,
    evidenceItems: [...attribution.evidenceItems, ...details.evidenceItems],
    suggestedAction: details.suggestedAction,
    brand: null,
    competitor: context.competitorsByAsin.get(snapshot.asin) ?? null
  });
}

function nullableDelta(before: number | null, after: number | null): number | null {
  return before === null || after === null ? null : after - before;
}

function toSnapshotDiffProduct(snapshot: SerpSnapshot): SnapshotDiffProduct {
  return {
    asin: snapshot.asin,
    title: snapshot.title,
    brand: snapshot.brand,
    imageUrl: snapshot.imageUrl,
    productUrl: snapshot.productUrl,
    rank: snapshot.organicRank ?? snapshot.absoluteRank,
    currentPrice: snapshot.currentPrice,
    rating: snapshot.rating,
    reviewCount: snapshot.reviewCount,
    couponText: snapshot.couponText,
    dealBadge: snapshot.dealBadge
  };
}
