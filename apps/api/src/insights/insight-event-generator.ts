import type {
  AsinWatchState,
  AttributionTag,
  BestsellerRankSnapshot,
  BrandMatrixSnapshot,
  BsrRankChange,
  CategoryMonitor,
  CategorySignalLog,
  CompetitorActivityEvent,
  CompetitorPoolItem,
  InsightEvent,
  InsightEventInput,
  InsightEventType,
  ProductPriceHistory
} from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { inferAttribution, type AttributionInput } from "./attribution-engine.js";
import {
  buildInsightEvent,
  isCoreCompetitor,
  daysBetween,
  medianPositiveReviewChange,
  priceLowWindowFor,
  priceRate,
  rankDelta
} from "./insight-event-builder.js";
import { loadInsightProductLookups, type CategoryInsightBuildContext } from "./insight-build-context.js";
import { buildSnapshotDiffEvents, findExistingSnapshotDiffEvents, snapshotDiffEventKey } from "./snapshot-diff-events.js";

export interface GenerateInsightEventsOptions {
  categoryId?: number;
  orgId?: number;
  collectionEvidence?: {
    snapshots: BestsellerRankSnapshot[];
    brands: BrandMatrixSnapshot[];
    rankChanges: BsrRankChange[];
    previousSnapshots: BestsellerRankSnapshot[];
  };
}

/** 洞察生成阶段每类证据的单次查询行数上限。 */
const INSIGHT_EVENT_LOOKUP_LIMIT = 1000;

export interface CategoryInsightContext extends CategoryInsightBuildContext {
  category: CategoryMonitor;
  keyword: null;
  date: string;
  snapshotsByAsin: Map<string, BestsellerRankSnapshot>;
  previousSnapshotsByAsin: Map<string, BestsellerRankSnapshot>;
  priceByAsin: Map<string, ProductPriceHistory>;
  brandByName: Map<string, BrandMatrixSnapshot>;
  brandTop100ShareChangeByName: Map<string, number>;
  coreCompetitorRising3DaysByAsin: Set<string>;
  competitorsByAsin: Map<string, CompetitorPoolItem>;
  watchByAsin: Map<string, AsinWatchState>;
  medianReviewChange: number | null;
}

export function generateInsightEvents(store: Store, date: string, options: GenerateInsightEventsOptions = {}): InsightEvent[] {
  const orgId = options.orgId ?? 1;
  const categories = resolveCategories(store, orgId, options.categoryId);
  const generated = new Map<string, InsightEventInput>();
  const changedAsins = new Set<string>();

  const sharedProductLookups = categories.length > 1 ? loadInsightProductLookups(store, orgId) : null;

  for (const category of categories) {
    const collectionEvidence = category.id === options.categoryId ? options.collectionEvidence : undefined;
    const limit = category.crawlTopN || INSIGHT_EVENT_LOOKUP_LIMIT;
    const snapshots = collectionEvidence && collectionEvidence.snapshots.length <= limit
      ? collectionEvidence.snapshots
      : store.listCategorySnapshots({ orgId, date, categoryId: category.id, limit });
    if (snapshots.length === 0) {
      continue;
    }

    const priceHistory = store.listProductPriceHistory({ orgId, date, categoryId: category.id, limit: INSIGHT_EVENT_LOOKUP_LIMIT });
    const activityEvents = store.listCategoryActivityEvents({ orgId, date, categoryId: category.id, limit: INSIGHT_EVENT_LOOKUP_LIMIT });
    const rankChanges = collectionEvidence
      ? collectionEvidence.rankChanges.filter((change) => change.changeType !== "unchanged").slice(0, INSIGHT_EVENT_LOOKUP_LIMIT)
      : store.listBsrRankChanges({
        date,
        sourceType: "category_bestseller",
        sourceId: category.id,
        includeUnchanged: false,
        limit: INSIGHT_EVENT_LOOKUP_LIMIT
      });
    const brandMatrix = collectionEvidence?.brands ?? store.listBrandMatrix({ orgId, date, categoryId: category.id });
    const previousSnapshots = collectionEvidence?.previousSnapshots ?? store.getPreviousCategorySnapshots(category.id, date, orgId);
    const categorySignals = store.listCategorySignals({ orgId, date, categoryId: category.id, limit: INSIGHT_EVENT_LOOKUP_LIMIT });
    const productLookups = sharedProductLookups ?? loadInsightProductLookups(store, orgId, [
      ...new Set(
        [...snapshots, ...priceHistory, ...activityEvents, ...rankChanges, ...categorySignals]
          .map((item) => item.asin)
          .filter((asin) => asin !== null)
      )
    ]);
    const context: CategoryInsightContext = {
      category,
      keyword: null,
      date,
      snapshotsByAsin: new Map(snapshots.map((item) => [item.asin, item])),
      previousSnapshotsByAsin: new Map(previousSnapshots.map((item) => [item.asin, item])),
      priceByAsin: new Map(priceHistory.map((item) => [item.asin, item])),
      brandByName: new Map(brandMatrix.map((item) => [item.brand, item])),
      brandTop100ShareChangeByName: buildBrandTop100ShareChanges(snapshots, previousSnapshots),
      coreCompetitorRising3DaysByAsin: store.getCategoryThreeDayRisingAsins(category.id, date, orgId),
      ...productLookups,
      medianReviewChange: medianPositiveReviewChange(priceHistory)
    };

    for (const event of activityEvents) {
      const insight = insightFromActivityEvent(context, event);
      if (insight) {
        generated.set(insight.id, insight);
      }
    }

    for (const change of rankChanges) {
      const insight = insightFromRankChange(context, change);
      if (insight && !generated.has(insight.id)) {
        generated.set(insight.id, insight);
      }
    }

    for (const price of priceHistory) {
      const insight = insightFromPriceLow(context, price, activityEvents);
      if (insight) {
        generated.set(insight.id, insight);
      }
    }

    for (const signal of categorySignals) {
      const insight = insightFromSignal(context, signal);
      if (insight) {
        generated.set(insight.id, insight);
      }
    }

    for (const snapshot of snapshots) {
      const previous = context.previousSnapshotsByAsin.get(snapshot.asin);
      if (previous) {
        for (const listingEvent of buildSnapshotDiffEvents(context, toSnapshotDiffProduct(snapshot), toSnapshotDiffProduct(previous))) {
          const key = snapshotDiffEventKey(listingEvent);
          if (key && listingEvent.asin) {
            changedAsins.add(listingEvent.asin);
            generated.set(key, listingEvent);
          } else {
            const existingId = store.listInsightEvents({
              orgId,
              date,
              asin: listingEvent.asin ?? undefined,
              eventType: listingEvent.eventType,
              limit: 1
            })[0]?.id;
            generated.set(listingEvent.id, existingId ? { ...listingEvent, id: existingId } : listingEvent);
          }
        }
      }
      const lowReview = insightFromLowReviewHighRank(context, snapshot);
      if (lowReview) {
        generated.set(lowReview.id, lowReview);
      }
      const coreRisk = insightFromCoreCompetitor(context, snapshot);
      if (coreRisk) {
        generated.set(coreRisk.id, coreRisk);
      }
    }
  }

  const matches = findExistingSnapshotDiffEvents(store, orgId, date, [...changedAsins]);
  const persisted = store.upsertInsightEvents(Array.from(generated, ([key, event]) => ({
    ...event, id: matches.get(key)?.id ?? event.id, orgId
  })));
  return persisted.sort((left, right) => right.scoreTotal - left.scoreTotal || left.id.localeCompare(right.id));
}

function resolveCategories(store: Store, orgId: number, categoryId?: number): CategoryMonitor[] {
  if (categoryId !== undefined) {
    const category = store.getCategoryMonitor(categoryId, orgId);
    return category ? [category] : [];
  }
  return store.listCategoryMonitors({ orgId, status: "enabled" });
}

function insightFromActivityEvent(context: CategoryInsightContext, event: CompetitorActivityEvent): InsightEventInput | null {
  const eventType = mapActivityEventType(event);
  if (!eventType) {
    return null;
  }
  const snapshot = event.asin ? context.snapshotsByAsin.get(event.asin) ?? null : null;
  const price = event.asin ? context.priceByAsin.get(event.asin) ?? null : null;
  const brand = event.brand ? context.brandByName.get(event.brand) ?? null : null;
  const competitor = event.asin ? context.competitorsByAsin.get(event.asin) ?? null : null;
  const attribution = inferAttribution(buildAttributionInput(context, {
    currentRank: event.rankAfter,
    previousRank: event.rankBefore,
    priceChangeRate: event.priceChangeRate,
    couponBefore: event.couponBefore,
    couponAfter: event.couponAfter,
    dealBefore: event.eventType === "deal_end" || event.eventType === "activity_end_rank_drop" ? event.dealType : null,
    dealAfter: event.eventType === "deal_start" ? event.dealType : null,
    reviewCount: event.reviewCountAfter ?? snapshot?.reviewCount ?? null,
    reviewCountChange: event.reviewCountChange ?? null,
    brand,
    daysListed: competitor ? daysBetween(competitor.firstSeenDate, context.date) + 1 : null
  }));
  const priceLowWindow = event.priceChangeRate !== null && event.priceChangeRate < 0 && price ? priceLowWindowFor(price) : null;
  return buildInsightEvent(context, {
    eventType,
    asin: event.asin,
    brandName: event.brand,
    title: event.title ?? snapshot?.title ?? null,
    productUrl: snapshot?.productUrl ?? null,
    imageUrl: snapshot?.imageUrl ?? null,
    sourceEventKey: event.eventKey,
    sourceEventType: event.eventType,
    currentRank: event.rankAfter,
    previousRank: event.rankBefore,
    rankChange: event.rankChange,
    priceBefore: event.priceBefore,
    priceAfter: event.priceAfter,
    priceChangeRate: event.priceChangeRate,
    reviewCount: event.reviewCountAfter ?? snapshot?.reviewCount ?? null,
    reviewCountBefore: event.reviewCountBefore ?? null,
    reviewCountAfter: event.reviewCountAfter ?? null,
    reviewCountChange: event.reviewCountChange ?? null,
    couponBefore: event.couponBefore,
    couponAfter: event.couponAfter,
    dealType: event.dealType,
    priceLowWindow,
    attributionTags: attributionTagsForSource(event.eventType, attribution.tags),
    evidenceItems: attribution.evidenceItems,
    suggestedAction: event.suggestedAction,
    brand,
    competitor
  });
}

function insightFromRankChange(context: CategoryInsightContext, change: BsrRankChange): InsightEventInput | null {
  const rankChange = change.rankChange ?? 0;
  const isRankSurge = change.changeType === "rank_up" && rankChange >= 20;
  const isRankDrop = change.changeType === "rank_down" && rankChange <= -20;
  if (change.changeType !== "dropped" && !isRankDrop && !isRankSurge) {
    return null;
  }
  const snapshot = context.snapshotsByAsin.get(change.asin) ?? null;
  const price = context.priceByAsin.get(change.asin) ?? null;
  const brand = change.brand ? context.brandByName.get(change.brand) ?? null : null;
  const competitor = context.competitorsByAsin.get(change.asin) ?? null;
  const eventType: InsightEventType = change.changeType === "dropped" ? "DROPPED_FROM_TOP100" : isRankSurge ? "RANK_SURGE" : "RANK_DROP";
  const suggestedAction = change.changeType === "dropped"
    ? "复盘该 ASIN 跌出 Top100 的价格、活动和品牌位变化。"
    : isRankSurge
      ? "检查同日价格、Coupon、Deal、Review 和关键词排名信号，并观察未来 3 天排名路径。"
      : "检查是否由活动结束、价格变化或竞品上攻导致排名下滑。";
  const attribution = inferAttribution(buildAttributionInput(context, {
    currentRank: change.currentRank,
    previousRank: change.previousRank,
    priceChangeRate: null,
    couponBefore: null,
    couponAfter: snapshot?.couponText ?? null,
    dealBefore: null,
    dealAfter: snapshot?.dealBadge ?? null,
    reviewCount: snapshot?.reviewCount ?? null,
    reviewCountChange: price?.reviewCountChange ?? null,
    brand,
    daysListed: competitor ? daysBetween(competitor.firstSeenDate, context.date) + 1 : null
  }));
  return buildInsightEvent(context, {
    eventType,
    asin: change.asin,
    brandName: change.brand,
    title: change.title,
    productUrl: snapshot?.productUrl ?? change.productUrl,
    imageUrl: snapshot?.imageUrl ?? null,
    sourceEventKey: `bsr_change:${change.asin}:${change.changeType}`,
    sourceEventType: change.changeType,
    currentRank: change.currentRank,
    previousRank: change.previousRank,
    rankChange: change.rankChange,
    priceBefore: null,
    priceAfter: change.currentPrice,
    priceChangeRate: null,
    reviewCount: snapshot?.reviewCount ?? null,
    reviewCountBefore: price?.previousReviewCount ?? null,
    reviewCountAfter: price?.reviewCount ?? null,
    reviewCountChange: price?.reviewCountChange ?? null,
    couponBefore: null,
    couponAfter: snapshot?.couponText ?? null,
    dealType: snapshot?.dealBadge ?? null,
    priceLowWindow: null,
    attributionTags: attribution.tags,
    evidenceItems: attribution.evidenceItems,
    suggestedAction,
    brand,
    competitor
  });
}

function insightFromPriceLow(
  context: CategoryInsightContext,
  price: ProductPriceHistory,
  activityEvents: CompetitorActivityEvent[]
): InsightEventInput | null {
  const lowWindow = priceLowWindowFor(price);
  if (!lowWindow) {
    return null;
  }
  const priceDropEvent = activityEvents.find((event) => event.asin === price.asin && event.eventType === "price_drop");
  if (!priceDropEvent) {
    return null;
  }
  const snapshot = context.snapshotsByAsin.get(price.asin) ?? null;
  const brand = price.brand ? context.brandByName.get(price.brand) ?? null : null;
  const competitor = context.competitorsByAsin.get(price.asin) ?? null;
  const attribution = inferAttribution(buildAttributionInput(context, {
    currentRank: snapshot?.rank ?? null,
    previousRank: priceDropEvent.rankBefore,
    priceChangeRate: priceDropEvent.priceChangeRate,
    couponBefore: priceDropEvent.couponBefore,
    couponAfter: priceDropEvent.couponAfter,
    dealBefore: null,
    dealAfter: priceDropEvent.dealType,
    reviewCount: price.reviewCount ?? null,
    reviewCountChange: price.reviewCountChange ?? null,
    brand,
    daysListed: competitor ? daysBetween(competitor.firstSeenDate, context.date) + 1 : null
  }));
  return buildInsightEvent(context, {
    eventType: "PRICE_NEW_LOW",
    asin: price.asin,
    brandName: price.brand,
    title: price.title,
    productUrl: price.productUrl ?? snapshot?.productUrl ?? null,
    imageUrl: price.imageUrl ?? snapshot?.imageUrl ?? null,
    sourceEventKey: `price_low:${price.asin}:${lowWindow}`,
    sourceEventType: "price_low",
    currentRank: snapshot?.rank ?? null,
    previousRank: priceDropEvent.rankBefore,
    rankChange: rankDelta(priceDropEvent.rankBefore, snapshot?.rank ?? priceDropEvent.rankAfter),
    priceBefore: priceDropEvent.priceBefore,
    priceAfter: price.currentPrice,
    priceChangeRate: priceDropEvent.priceChangeRate,
    reviewCount: price.reviewCount ?? null,
    reviewCountBefore: price.previousReviewCount ?? null,
    reviewCountAfter: price.reviewCount ?? null,
    reviewCountChange: price.reviewCountChange ?? null,
    couponBefore: priceDropEvent.couponBefore,
    couponAfter: price.couponText ?? null,
    dealType: price.dealBadge ?? null,
    priceLowWindow: lowWindow,
    attributionTags: attribution.tags,
    evidenceItems: [...attribution.evidenceItems, `价格触达 ${lowWindow} 新低`],
    suggestedAction: "记录该低价点，连续观察 3 天排名是否维持，判断是否为价格战信号。",
    brand,
    competitor
  });
}

/**
 * Page-level structure signals (brand concentration) have no single ASIN; the
 * event carries the CR3 evidence text and the category/keyword scope only.
 */
function insightFromStructureSignal(
  context: CategoryInsightContext,
  signal: CategorySignalLog
): InsightEventInput {
  return buildInsightEvent(context, {
    eventType: "BRAND_CONCENTRATION_SURGE",
    asin: null,
    brandName: null,
    title: null,
    productUrl: null,
    imageUrl: null,
    sourceEventKey: `signal:${signal.signalType}:${context.date}`,
    sourceEventType: signal.signalType,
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
    evidenceItems: [signal.content],
    suggestedAction: "复核头部品牌近期动作（上新/降价/广告），评估自身差异化与货架占位策略。",
    brand: null,
    competitor: null
  });
}

export function insightFromSignal(context: CategoryInsightContext, signal: CategorySignalLog): InsightEventInput | null {
  if (signal.signalType === "brand_concentration_surge") {
    return insightFromStructureSignal(context, signal);
  }
  if (!signal.asin) {
    return null;
  }
  if (signal.signalType === "badge_gained" || signal.signalType === "badge_lost") {
    return insightFromMerchandisingSignal(context, signal, "BADGE_CHANGED");
  }
  if (signal.signalType === "rating_share_up" || signal.signalType === "rating_share_down") {
    return insightFromMerchandisingSignal(context, signal, "RATING_STRUCTURE_SHIFT");
  }
  if (signal.signalType === "purchases_surge") {
    return insightFromMerchandisingSignal(context, signal, "PURCHASE_SURGE");
  }
  if (signal.signalType === "listing_asset_gained") {
    return insightFromMerchandisingSignal(context, signal, "LISTING_ASSET_UPGRADE");
  }
  if (signal.signalType !== "new_product_breakout") {
    return null;
  }
  const snapshot = context.snapshotsByAsin.get(signal.asin) ?? null;
  const price = context.priceByAsin.get(signal.asin) ?? null;
  const brand = signal.brand ? context.brandByName.get(signal.brand) ?? null : null;
  const competitor = context.competitorsByAsin.get(signal.asin) ?? null;
  const attribution = inferAttribution(buildAttributionInput(context, {
    currentRank: signal.rank,
    previousRank: signal.previousRank,
    priceChangeRate: null,
    couponBefore: null,
    couponAfter: snapshot?.couponText ?? null,
    dealBefore: null,
    dealAfter: snapshot?.dealBadge ?? null,
    reviewCount: snapshot?.reviewCount ?? null,
    reviewCountChange: price?.reviewCountChange ?? null,
    brand,
    daysListed: competitor ? daysBetween(competitor.firstSeenDate, context.date) + 1 : null
  }));
  return buildInsightEvent(context, {
    eventType: "NEW_PRODUCT_BREAKOUT",
    asin: signal.asin,
    brandName: signal.brand,
    title: signal.title ?? snapshot?.title ?? null,
    productUrl: snapshot?.productUrl ?? null,
    imageUrl: snapshot?.imageUrl ?? null,
    sourceEventKey: `signal:${signal.signalType}:${signal.asin}`,
    sourceEventType: signal.signalType,
    currentRank: signal.rank,
    previousRank: signal.previousRank,
    rankChange: rankDelta(signal.previousRank, signal.rank),
    priceBefore: signal.previousPrice,
    priceAfter: signal.price,
    priceChangeRate: priceRate(signal.previousPrice, signal.price),
    reviewCount: snapshot?.reviewCount ?? null,
    reviewCountBefore: price?.previousReviewCount ?? null,
    reviewCountAfter: price?.reviewCount ?? snapshot?.reviewCount ?? null,
    reviewCountChange: price?.reviewCountChange ?? null,
    couponBefore: null,
    couponAfter: snapshot?.couponText ?? null,
    dealType: snapshot?.dealBadge ?? null,
    priceLowWindow: price ? priceLowWindowFor(price) : null,
    attributionTags: attributionTagsForSource(signal.signalType, attribution.tags),
    evidenceItems: [...attribution.evidenceItems, signal.content],
    suggestedAction: "加入观察，跟踪 3/7/14 天后是否仍能维持 Top50/Top100。",
    brand,
    competitor
  });
}

/**
 * Turn a detail-page merchandising signal (badge / rating mix / monthly
 * purchases) into an action-center event. These signals already passed the
 * detail-provenance guard in `analyzeCategorySignals`, so the before/after
 * values come from two real detail reads.
 */
function insightFromMerchandisingSignal(
  context: CategoryInsightContext,
  signal: CategorySignalLog,
  eventType: "BADGE_CHANGED" | "RATING_STRUCTURE_SHIFT" | "PURCHASE_SURGE" | "LISTING_ASSET_UPGRADE"
): InsightEventInput | null {
  if (!signal.asin) {
    return null;
  }
  const snapshot = context.snapshotsByAsin.get(signal.asin) ?? null;
  const previous = context.previousSnapshotsByAsin.get(signal.asin) ?? null;
  const price = context.priceByAsin.get(signal.asin) ?? null;
  const brand = signal.brand ? context.brandByName.get(signal.brand) ?? null : null;
  const competitor = context.competitorsByAsin.get(signal.asin) ?? null;
  const attribution = inferAttribution(buildAttributionInput(context, {
    currentRank: signal.rank,
    previousRank: signal.previousRank,
    priceChangeRate: null,
    couponBefore: null,
    couponAfter: snapshot?.couponText ?? null,
    dealBefore: null,
    dealAfter: snapshot?.dealBadge ?? null,
    reviewCount: snapshot?.reviewCount ?? null,
    reviewCountChange: price?.reviewCountChange ?? null,
    brand,
    daysListed: competitor ? daysBetween(competitor.firstSeenDate, context.date) + 1 : null
  }));

  return buildInsightEvent(context, {
    eventType,
    asin: signal.asin,
    brandName: signal.brand,
    title: signal.title ?? snapshot?.title ?? null,
    productUrl: snapshot?.productUrl ?? null,
    imageUrl: snapshot?.imageUrl ?? null,
    sourceEventKey: `signal:${signal.signalType}:${signal.asin}`,
    sourceEventType: signal.signalType,
    currentRank: signal.rank,
    previousRank: signal.previousRank,
    rankChange: rankDelta(signal.previousRank, signal.rank),
    priceBefore: signal.previousPrice,
    priceAfter: signal.price,
    priceChangeRate: priceRate(signal.previousPrice, signal.price),
    reviewCount: snapshot?.reviewCount ?? null,
    reviewCountBefore: price?.previousReviewCount ?? null,
    reviewCountAfter: price?.reviewCount ?? snapshot?.reviewCount ?? null,
    reviewCountChange: price?.reviewCountChange ?? null,
    couponBefore: null,
    couponAfter: snapshot?.couponText ?? null,
    dealType: snapshot?.dealBadge ?? null,
    badgeBefore: previous?.cardBadge ?? null,
    badgeAfter: snapshot?.cardBadge ?? null,
    fiveStarShareBefore: previous?.ratingDistribution?.fiveStar ?? null,
    fiveStarShareAfter: snapshot?.ratingDistribution?.fiveStar ?? null,
    boughtInPastMonthBefore: previous?.boughtInPastMonth ?? null,
    boughtInPastMonthAfter: snapshot?.boughtInPastMonth ?? null,
    priceLowWindow: price ? priceLowWindowFor(price) : null,
    attributionTags: attributionTagsForSource(signal.signalType, attribution.tags),
    evidenceItems: [...attribution.evidenceItems, signal.content],
    suggestedAction: suggestedActionForMerchandising(eventType),
    brand,
    competitor
  });
}

function suggestedActionForMerchandising(
  eventType: "BADGE_CHANGED" | "RATING_STRUCTURE_SHIFT" | "PURCHASE_SURGE" | "LISTING_ASSET_UPGRADE"
): string {
  if (eventType === "BADGE_CHANGED") {
    return "核对该 ASIN 的 Listing 质量与类目排名，判断推荐位变化是否来自页面改动或竞品让位。";
  }
  if (eventType === "RATING_STRUCTURE_SHIFT") {
    return "检查评分分布与评论增长来源，确认是否为集中差评、补评或变体合并。";
  }
  if (eventType === "LISTING_ASSET_UPGRADE") {
    return "拆解该竞品新增的 A+/视频/品牌故事内容，评估是否需要跟进详情页改版。";
  }
  return "检查价格、Coupon/Deal 与广告投放节奏，判断销量热度是否可持续。";
}

function toSnapshotDiffProduct(snapshot: BestsellerRankSnapshot) {
  return {
    asin: snapshot.asin,
    title: snapshot.title,
    brand: snapshot.brand,
    imageUrl: snapshot.imageUrl,
    productUrl: snapshot.productUrl,
    rank: snapshot.rank,
    currentPrice: snapshot.currentPrice,
    rating: snapshot.rating,
    reviewCount: snapshot.reviewCount,
    couponText: snapshot.couponText,
    dealBadge: snapshot.dealBadge
  };
}

function insightFromLowReviewHighRank(context: CategoryInsightContext, snapshot: BestsellerRankSnapshot): InsightEventInput | null {
  if (snapshot.reviewCount === null || snapshot.reviewCount >= 100 || snapshot.rank > 50) {
    return null;
  }
  const price = context.priceByAsin.get(snapshot.asin) ?? null;
  const brand = snapshot.brand ? context.brandByName.get(snapshot.brand) ?? null : null;
  const competitor = context.competitorsByAsin.get(snapshot.asin) ?? null;
  const attribution = inferAttribution(buildAttributionInput(context, {
    currentRank: snapshot.rank,
    previousRank: null,
    priceChangeRate: null,
    couponBefore: null,
    couponAfter: snapshot.couponText,
    dealBefore: null,
    dealAfter: snapshot.dealBadge,
    reviewCount: snapshot.reviewCount,
    reviewCountChange: price?.reviewCountChange ?? null,
    brand,
    daysListed: competitor ? daysBetween(competitor.firstSeenDate, context.date) + 1 : null
  }));
  return buildInsightEvent(context, {
    eventType: "LOW_REVIEW_HIGH_RANK",
    asin: snapshot.asin,
    brandName: snapshot.brand,
    title: snapshot.title,
    productUrl: snapshot.productUrl,
    imageUrl: snapshot.imageUrl,
    sourceEventKey: `low_review_high_rank:${snapshot.asin}`,
    sourceEventType: "low_review_high_rank",
    currentRank: snapshot.rank,
    previousRank: null,
    rankChange: null,
    priceBefore: null,
    priceAfter: snapshot.currentPrice,
    priceChangeRate: null,
    reviewCount: snapshot.reviewCount,
    reviewCountBefore: price?.previousReviewCount ?? null,
    reviewCountAfter: snapshot.reviewCount,
    reviewCountChange: price?.reviewCountChange ?? null,
    couponBefore: null,
    couponAfter: snapshot.couponText,
    dealType: snapshot.dealBadge,
    priceLowWindow: price ? priceLowWindowFor(price) : null,
    attributionTags: attribution.tags,
    evidenceItems: [...attribution.evidenceItems, `Review ${snapshot.reviewCount}，当前排名 #${snapshot.rank}`],
    suggestedAction: "加入新品/低评论高排名观察清单，判断是否存在可学习的价格或活动节奏。",
    brand,
    competitor
  });
}

function insightFromCoreCompetitor(context: CategoryInsightContext, snapshot: BestsellerRankSnapshot): InsightEventInput | null {
  const competitor = context.competitorsByAsin.get(snapshot.asin) ?? null;
  const watch = context.watchByAsin.get(snapshot.asin) ?? null;
  const isCore = isCoreCompetitor(competitor, watch);
  if (!isCore || snapshot.rank > 50) {
    return null;
  }
  const price = context.priceByAsin.get(snapshot.asin) ?? null;
  const brand = snapshot.brand ? context.brandByName.get(snapshot.brand) ?? null : null;
  const attribution = inferAttribution(buildAttributionInput(context, {
    currentRank: snapshot.rank,
    previousRank: null,
    priceChangeRate: null,
    couponBefore: null,
    couponAfter: snapshot.couponText,
    dealBefore: null,
    dealAfter: snapshot.dealBadge,
    reviewCount: snapshot.reviewCount,
    reviewCountChange: price?.reviewCountChange ?? null,
    brand,
    daysListed: competitor ? daysBetween(competitor.firstSeenDate, context.date) + 1 : null
  }));
  return buildInsightEvent(context, {
    eventType: "CORE_COMPETITOR_RISK",
    asin: snapshot.asin,
    brandName: snapshot.brand,
    title: snapshot.title,
    productUrl: snapshot.productUrl,
    imageUrl: snapshot.imageUrl,
    sourceEventKey: `core_risk:${snapshot.asin}`,
    sourceEventType: "core_competitor",
    currentRank: snapshot.rank,
    previousRank: null,
    rankChange: null,
    priceBefore: null,
    priceAfter: snapshot.currentPrice,
    priceChangeRate: null,
    reviewCount: snapshot.reviewCount,
    reviewCountBefore: price?.previousReviewCount ?? null,
    reviewCountAfter: snapshot.reviewCount,
    reviewCountChange: price?.reviewCountChange ?? null,
    couponBefore: null,
    couponAfter: snapshot.couponText,
    dealType: snapshot.dealBadge,
    priceLowWindow: price ? priceLowWindowFor(price) : null,
    attributionTags: attribution.tags,
    evidenceItems: [...attribution.evidenceItems, `核心竞品当前进入 Top${snapshot.rank <= 20 ? "20" : "50"}`],
    suggestedAction: "复核该核心竞品的价格、Coupon/Deal 和 Review 节奏，必要时升级为今日重点跟进。",
    brand,
    competitor
  });
}

function buildAttributionInput(
  context: CategoryInsightContext,
  input: Omit<AttributionInput, "medianReviewChange" | "brandRisingCount" | "brandNewTop100Count"> & {
    brand: BrandMatrixSnapshot | null;
    daysListed: number | null;
  }
): AttributionInput {
  return {
    currentRank: input.currentRank,
    previousRank: input.previousRank,
    priceChangeRate: input.priceChangeRate,
    couponBefore: input.couponBefore,
    couponAfter: input.couponAfter,
    dealBefore: input.dealBefore,
    dealAfter: input.dealAfter,
    reviewCount: input.reviewCount,
    reviewCountChange: input.reviewCountChange,
    medianReviewChange: context.medianReviewChange,
    daysListed: input.daysListed,
    brandRisingCount: input.brand?.rankUpCount ?? null,
    brandNewTop100Count: input.brand?.newEntryCount ?? null
  };
}

function mapActivityEventType(event: CompetitorActivityEvent): InsightEventType | null {
  if (event.eventType === "new_entry_top50") {
    return event.rankAfter !== null && event.rankAfter <= 20 ? "NEW_TOP20_ENTRY" : "NEW_TOP50_ENTRY";
  }
  if (event.eventType === "new_entry_top100") return "NEW_TOP100_ENTRY";
  if (event.eventType === "rank_surge") return "RANK_SURGE";
  if (event.eventType === "price_drop") return "PRICE_DROP";
  if (event.eventType === "coupon_start" || event.eventType === "coupon_increase") return "COUPON_ADDED";
  if (event.eventType === "coupon_end") return "COUPON_REMOVED";
  if (event.eventType === "deal_start") return "DEAL_ADDED";
  if (event.eventType === "deal_end") return "DEAL_REMOVED";
  if (event.eventType === "review_growth") return "REVIEW_SPIKE";
  if (event.eventType === "brand_matrix_push") return "BRAND_MATRIX_SURGE";
  if (event.eventType === "brand_matrix_drop") return "BRAND_MATRIX_DROP";
  if (event.eventType === "activity_end_rank_drop") return "RANK_DROP";
  return null;
}

function attributionTagsForSource(sourceType: string, tags: AttributionTag[]): AttributionTag[] {
  if (sourceType === "brand_matrix_push") {
    return withRequiredAttributionTag(tags, "BRAND_MATRIX_PUSH");
  }
  if (sourceType === "brand_matrix_drop") {
    return removeAttributionTag(tags, "BRAND_MATRIX_PUSH");
  }
  if (sourceType === "new_product_breakout") {
    return withRequiredAttributionTag(tags, "NEW_PRODUCT_PUSH");
  }
  return tags;
}

function withRequiredAttributionTag(tags: AttributionTag[], tag: AttributionTag): AttributionTag[] {
  return [...new Set([...tags.filter((item) => item !== "NO_CLEAR_DRIVER"), tag])];
}

function removeAttributionTag(tags: AttributionTag[], tag: AttributionTag): AttributionTag[] {
  const filtered = tags.filter((item) => item !== tag && item !== "NO_CLEAR_DRIVER");
  return filtered.length > 0 ? [...new Set(filtered)] : ["NO_CLEAR_DRIVER"];
}

function buildBrandTop100ShareChanges(
  currentSnapshots: BestsellerRankSnapshot[],
  previousSnapshots: BestsellerRankSnapshot[]
): Map<string, number> {
  const current = brandTop100Shares(currentSnapshots);
  const previous = brandTop100Shares(previousSnapshots);
  if (current.size === 0 || previous.size === 0) {
    return new Map();
  }
  return new Map(
    [...new Set([...current.keys(), ...previous.keys()])].map((brand) => [
      brand,
      roundShareChange((current.get(brand) ?? 0) - (previous.get(brand) ?? 0))
    ])
  );
}

function brandTop100Shares(snapshots: BestsellerRankSnapshot[]): Map<string, number> {
  const top100 = snapshots.filter((item) => item.rank <= 100);
  if (top100.length === 0) {
    return new Map();
  }
  const counts = new Map<string, number>();
  for (const item of top100) {
    const brand = item.brand?.trim() || "Unknown";
    counts.set(brand, (counts.get(brand) ?? 0) + 1);
  }
  return new Map([...counts.entries()].map(([brand, count]) => [brand, count / top100.length]));
}

function roundShareChange(value: number): number {
  return Math.round(value * 10000) / 10000;
}
