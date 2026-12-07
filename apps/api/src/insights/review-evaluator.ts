import type {
  BestsellerRankSnapshot,
  BrandMatrixSnapshot,
  InsightEvent,
  InsightReviewResult
} from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import type { InsightReviewUpdate } from "../store/types.js";
import { scheduleNextReviewDate } from "./review-scheduler.js";
import { canonicalImageUrl, normalizeListingText } from "./listing-diff.js";

interface ReviewDecision {
  result: InsightReviewResult;
  reason: string;
}

interface CategoryReviewEvidence {
  snapshots: BestsellerRankSnapshot[];
  pricesByAsin?: Map<string, number | null>;
  brands?: BrandMatrixSnapshot[];
}

const successRankThresholdByType: Partial<Record<InsightEvent["eventType"], number>> = {
  NEW_TOP20_ENTRY: 20,
  NEW_TOP50_ENTRY: 50,
  NEW_TOP100_ENTRY: 100,
  NEW_PRODUCT_BREAKOUT: 50,
  LOW_REVIEW_HIGH_RANK: 50,
  CORE_COMPETITOR_RISK: 50
};

const positiveAsinEventTypes: ReadonlySet<InsightEvent["eventType"]> = new Set([
  "NEW_TOP100_ENTRY",
  "NEW_TOP50_ENTRY",
  "NEW_TOP20_ENTRY",
  "RANK_SURGE",
  "PRICE_DROP",
  "PRICE_NEW_LOW",
  "COUPON_ADDED",
  "DEAL_ADDED",
  "REVIEW_SPIKE",
  "NEW_PRODUCT_BREAKOUT",
  "LOW_REVIEW_HIGH_RANK",
  "CORE_COMPETITOR_RISK"
]);

const dropAsinEventTypes: ReadonlySet<InsightEvent["eventType"]> = new Set([
  "RANK_DROP",
  "DROPPED_FROM_TOP100",
  "COUPON_REMOVED",
  "DEAL_REMOVED"
]);

export interface EvaluateDueReviewOptions {
  categoryId?: number;
  orgId?: number;
  collectionEvidence?: Pick<CategoryReviewEvidence, "snapshots" | "brands">;
}

export function evaluateDueInsightEventReviews(store: Store, date: string, options: EvaluateDueReviewOptions = {}): InsightEvent[] {
  // 用 store.claimReviewDueEvents 原子认领一批 due events,避免和另一个 evaluator /
  // worker 重启产生竞态——claim 是事务内的 INSERT OR IGNORE,任何并发 evaluator 拿到
  // 的批次不会重叠。claim_id 在 finally 中释放,崩溃则由 claim 表的 stale 清理兜底。
  const claimId = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const claimed = store.claimReviewDueEvents(date, claimId, options);
  if (claimed.length === 0) {
    return [];
  }
  const reviewed: InsightEvent[] = [];
  try {
    store.runInTransaction(() => {
      const evidenceByCategory = new Map<string, CategoryReviewEvidence>();
      const { orgId, categoryId, collectionEvidence } = options;
      if (orgId !== undefined && categoryId !== undefined && collectionEvidence) {
        evidenceByCategory.set(`${orgId}|${categoryId}`, { ...collectionEvidence });
      }
      const reviews = new Map<string, InsightReviewUpdate>();
      for (const event of claimed) {
        const decision = evaluateReview(store, event, date, evidenceByCategory);
        const nextReviewDueDate = scheduleNextReviewDate({
          eventDate: event.eventDate,
          eventType: event.eventType,
          scoreLevel: event.scoreLevel,
          attributionTags: event.attributionTags
        }, date);
        reviews.set(event.id, { result: decision.result, note: decision.reason, nextReviewDueDate });
      }
      reviewed.push(...store.markInsightEventsReviewed(reviews, options.orgId));
    });
  } finally {
    store.releaseReviewClaim(claimId);
  }
  return reviewed;
}

export function evaluateInsightEventReview(store: Store, event: InsightEvent, date: string): ReviewDecision {
  return evaluateReview(store, event, date, new Map());
}

function evaluateReview(
  store: Store,
  event: InsightEvent,
  date: string,
  evidenceByCategory: Map<string, CategoryReviewEvidence>
): ReviewDecision {
  if (!event.categoryId) {
    return {
      result: "UNCLEAR",
      reason: buildNote(date, event, { result: "UNCLEAR", reason: "event has no categoryId to compare against current BSR data" })
    };
  }

  const scope = { orgId: event.orgId, date, categoryId: event.categoryId };
  const key = `${scope.orgId}|${scope.categoryId}`;
  let evidence = evidenceByCategory.get(key);
  if (!evidence) {
    evidence = { snapshots: store.listCategorySnapshots({ ...scope, limit: 1000 }) };
    evidenceByCategory.set(key, evidence);
  }
  if (evidence.snapshots.length === 0) {
    return {
      result: "UNCLEAR",
      reason: buildNote(date, event, { result: "UNCLEAR", reason: "no category snapshot exists for the review date" })
    };
  }

  if (event.asin) {
    const snapshot = evidence.snapshots.find((item) => item.asin === event.asin) ?? null;
    evidence.pricesByAsin ??= store.getCategoryReviewPrices(scope.categoryId, date, scope.orgId);
    const price = evidence.pricesByAsin.get(event.asin);
    const decision = evaluateAsinEvent(event, snapshot, price);
    return {
      result: decision.result,
      reason: buildNote(date, event, decision, { snapshot, price })
    };
  }

  if (event.brand) {
    evidence.brands ??= store.listBrandMatrix(scope);
    const brand = evidence.brands.find((item) => item.brand === event.brand) ?? null;
    const decision = evaluateBrandEvent(event, brand);
    return {
      result: decision.result,
      reason: buildNote(date, event, decision, { brand })
    };
  }

  return {
    result: "UNCLEAR",
    reason: buildNote(date, event, { result: "UNCLEAR", reason: "事件缺少可对比的 ASIN 或品牌信息" })
  };
}

function evaluateAsinEvent(
  event: InsightEvent,
  snapshot: BestsellerRankSnapshot | null,
  price: number | null | undefined
): ReviewDecision {
  if (!snapshot) {
    return evaluateMissingAsin(event);
  }
  if (event.eventType === "RATING_DROP") {
    return evaluateRatingDrop(event, snapshot);
  }
  if (event.eventType === "LISTING_CHANGED") {
    return evaluateListingChange(event, snapshot);
  }
  if (event.eventType === "BADGE_CHANGED") {
    return evaluateBadgeChanged(event, snapshot);
  }
  if (event.eventType === "RATING_STRUCTURE_SHIFT") {
    return evaluateRatingStructureShift(event, snapshot);
  }
  if (event.eventType === "PURCHASE_SURGE") {
    return evaluatePurchaseSurge(event, snapshot);
  }
  if (event.eventType === "LISTING_ASSET_UPGRADE") {
    return evaluateListingAssetUpgrade(event, snapshot);
  }
  if (dropAsinEventTypes.has(event.eventType)) {
    return evaluateDropAsinEvent(event, snapshot);
  }
  if (positiveAsinEventTypes.has(event.eventType)) {
    return evaluatePositiveAsinEvent(event, snapshot, price);
  }
  return {
    result: "UNCLEAR",
    reason: `暂不支持自动复盘的 ASIN 事件类型 ${event.eventType}`
  };
}

function evaluateRatingDrop(event: InsightEvent, snapshot: BestsellerRankSnapshot): ReviewDecision {
  const before = event.evidence.ratingBefore;
  const after = event.evidence.ratingAfter;
  const current = snapshot.rating;
  if (before == null || after == null || current == null) {
    return { result: "UNCLEAR", reason: "复盘快照缺少完整的评分证据" };
  }
  if (current >= before) {
    return { result: "REVERTED", reason: `评分已回升至 ${current.toFixed(1)}（事件时 ${after.toFixed(1)}）` };
  }
  if (current <= after) {
    return { result: "CONTINUING", reason: `评分仍处于或低于事件时的 ${after.toFixed(1)}` };
  }
  return { result: "CONTINUING", reason: `评分部分回升至 ${current.toFixed(1)}，但仍低于事件前的 ${before.toFixed(1)}` };
}

function evaluateListingChange(event: InsightEvent, snapshot: BestsellerRankSnapshot): ReviewDecision {
  const fields = event.evidence.listingChangedFields ?? [];
  if (fields.length === 0) {
    return { result: "UNCLEAR", reason: "事件证据缺少 Listing 变化字段" };
  }
  const matchesAfter = fields.every((field) => field === "title"
    ? normalizeListingText(snapshot.title) === normalizeListingText(event.evidence.titleAfter)
    : canonicalImageUrl(snapshot.imageUrl) === canonicalImageUrl(event.evidence.imageUrlAfter));
  if (matchesAfter) {
    return { result: "CONTINUING", reason: `Listing 的 ${fields.join(", ")} 变化仍然生效` };
  }
  const matchesBefore = fields.every((field) => field === "title"
    ? normalizeListingText(snapshot.title) === normalizeListingText(event.evidence.titleBefore)
    : canonicalImageUrl(snapshot.imageUrl) === canonicalImageUrl(event.evidence.imageUrlBefore));
  if (matchesBefore) {
    return { result: "REVERTED", reason: `Listing 的 ${fields.join(", ")} 已回退到事件前的状态` };
  }
  return { result: "UNCLEAR", reason: `Listing 在事件（${fields.join(", ")}）之后又发生了新的变化` };
}

/** Recommendation badge can disappear between reads; require a detail read to judge. */
function evaluateBadgeChanged(event: InsightEvent, snapshot: BestsellerRankSnapshot): ReviewDecision {
  if (!snapshot.detailCollectedAt) {
    return { result: "UNCLEAR", reason: "复盘快照没有读取详情页，无法确认推荐位状态" };
  }
  const current = snapshot.cardBadge ?? null;
  const after = event.evidence.badgeAfter ?? null;
  const before = event.evidence.badgeBefore ?? null;
  if (current === after) {
    return { result: "CONTINUING", reason: `推荐位仍为 ${current ?? "无"}` };
  }
  if (current === before) {
    return { result: "REVERTED", reason: `推荐位已回到事件前的 ${before ?? "无"}` };
  }
  return { result: "UNCLEAR", reason: `推荐位在事件后再次变化（当前 ${current ?? "无"}）` };
}

function evaluateRatingStructureShift(event: InsightEvent, snapshot: BestsellerRankSnapshot): ReviewDecision {
  const current = snapshot.ratingDistribution?.fiveStar ?? null;
  const after = event.evidence.fiveStarShareAfter ?? null;
  const before = event.evidence.fiveStarShareBefore ?? null;
  if (current === null || after === null) {
    return { result: "UNCLEAR", reason: "复盘快照缺少评分分布" };
  }
  // Percentages wobble by a point or two day to day; only a real move counts.
  if (Math.abs(current - after) <= 2) {
    return { result: "CONTINUING", reason: `五星占比仍接近事件时的 ${after}%` };
  }
  if (before !== null && Math.abs(current - before) <= 2) {
    return { result: "REVERTED", reason: `五星占比已回到事件前的 ${before}%` };
  }
  return { result: "UNCLEAR", reason: `五星占比在事件后继续变化（当前 ${current}%）` };
}

function evaluateListingAssetUpgrade(event: InsightEvent, snapshot: BestsellerRankSnapshot): ReviewDecision {
  if (!snapshot.detailCollectedAt) {
    return { result: "UNCLEAR", reason: "复盘快照没有读取详情页，无法确认 Listing 资产状态" };
  }
  // The signal does not record which asset appeared, so continuation means "the
  // listing still shows at least one of them" rather than a per-asset comparison.
  const assets = [
    snapshot.hasAplusContent ? "A+" : null,
    snapshot.hasVideo ? "视频" : null,
    snapshot.hasBrandStory ? "品牌故事" : null
  ].filter((value): value is string => value !== null);
  if (assets.length > 0) {
    return { result: "CONTINUING", reason: `Listing 资产仍在：${assets.join("、")}` };
  }
  return { result: "REVERTED", reason: "A+ 内容、视频与品牌故事均已不可见" };
}

function evaluatePurchaseSurge(event: InsightEvent, snapshot: BestsellerRankSnapshot): ReviewDecision {
  const current = snapshot.boughtInPastMonth ?? null;
  const after = event.evidence.boughtInPastMonthAfter ?? null;
  const before = event.evidence.boughtInPastMonthBefore ?? null;
  if (current === null || after === null) {
    return { result: "UNCLEAR", reason: "复盘快照缺少月购量" };
  }
  if (current >= after) {
    return { result: "CONTINUING", reason: `月购仍不低于事件时的 ${after}+` };
  }
  if (before !== null && current <= before) {
    return { result: "REVERTED", reason: `月购已回落到事件前的 ${before}+` };
  }
  return { result: "UNCLEAR", reason: `月购回落到 ${current}+，低于事件时但高于事件前` };
}

function evaluateMissingAsin(event: InsightEvent): ReviewDecision {
  if (dropAsinEventTypes.has(event.eventType)) {
    return {
      result: "CONFIRMED",
      reason: "该 ASIN 仍不在当前采集的 BSR 快照中"
    };
  }
  return {
    result: "FAILED",
    reason: "该 ASIN 已不在当前采集的 BSR 快照中"
  };
}

function evaluatePositiveAsinEvent(
  event: InsightEvent,
  snapshot: BestsellerRankSnapshot,
  price: number | null | undefined
): ReviewDecision {
  const currentRank = snapshot.rank;
  const targetRank = successRankThresholdByType[event.eventType];
  if (targetRank !== undefined && currentRank <= targetRank) {
    return {
      result: "CONFIRMED",
      reason: `当前 BSR #${currentRank} 仍保持在 Top${targetRank} 内`
    };
  }

  const originalRank = event.evidence.currentRank;
  if (originalRank !== null && originalRank !== undefined && currentRank <= originalRank) {
    return {
      result: "CONFIRMED",
      reason: `当前 BSR #${currentRank} 保持或优于事件时的 #${originalRank}`
    };
  }

  const evidenceReason = continuingEvidenceReason(event, snapshot, price);
  if (evidenceReason && currentRank <= 100) {
    return {
      result: "CONFIRMED",
      reason: evidenceReason
    };
  }

  if (currentRank <= 100) {
    return {
      result: "CONTINUING",
      reason: `当前 BSR #${currentRank} 仍在采集到的 Top100 范围内`
    };
  }

  return {
    result: "REVERTED",
    reason: `当前 BSR #${currentRank} 已移出原始机会区间`
  };
}

function evaluateDropAsinEvent(event: InsightEvent, snapshot: BestsellerRankSnapshot): ReviewDecision {
  if (event.eventType === "DROPPED_FROM_TOP100") {
    return {
      result: "REVERTED",
      reason: `该 ASIN 已重新回到采集的 BSR 榜单 #${snapshot.rank}`
    };
  }

  if (event.eventType === "COUPON_REMOVED" && snapshot.couponText) {
    return {
      result: "REVERTED",
      reason: "复盘快照中 Coupon 再次出现"
    };
  }
  if (event.eventType === "DEAL_REMOVED" && snapshot.dealBadge) {
    return {
      result: "REVERTED",
      reason: "复盘快照中 Deal 标识再次出现"
    };
  }

  const previousRank = event.evidence.previousRank;
  if (previousRank !== null && previousRank !== undefined && snapshot.rank <= previousRank) {
    return {
      result: "REVERTED",
      reason: `当前 BSR #${snapshot.rank} 已回升至事件前的 #${previousRank} 区间`
    };
  }

  const originalRank = event.evidence.currentRank;
  if (originalRank !== null && originalRank !== undefined && snapshot.rank >= originalRank) {
    return {
      result: "CONFIRMED",
      reason: `排名下滑持续：当前 BSR #${snapshot.rank}（事件时 #${originalRank}）`
    };
  }

  return {
    result: "CONTINUING",
    reason: `当前 BSR #${snapshot.rank} 有所改善，但尚不足以确认已恢复`
  };
}

function evaluateBrandEvent(event: InsightEvent, brand: BrandMatrixSnapshot | null): ReviewDecision {
  if (!brand) {
    return {
      result: event.eventType === "BRAND_MATRIX_DROP" ? "CONFIRMED" : "FAILED",
      reason: "该品牌已不在当前品牌矩阵中"
    };
  }

  const originalTop100 = event.evidence.brandTop100Count ?? 0;
  if (event.eventType === "BRAND_MATRIX_SURGE") {
    if (brand.productCountTop100 >= originalTop100 || brand.rankUpCount > 0 || brand.newEntryCount > 0) {
      return {
        result: "CONFIRMED",
        reason: `品牌矩阵仍有 ${brand.productCountTop100} 个 Top100 ASIN`
      };
    }
    if (brand.productCountTop100 > 0) {
      return {
        result: "CONTINUING",
        reason: `品牌仍可见，当前 ${brand.productCountTop100} 个 Top100 ASIN`
      };
    }
    return {
      result: "FAILED",
      reason: "品牌上攻已从当前品牌矩阵中消失"
    };
  }

  if (event.eventType === "BRAND_MATRIX_DROP") {
    if (brand.productCountTop100 < originalTop100 || brand.droppedCount > 0) {
      return {
        result: "CONFIRMED",
        reason: `品牌矩阵疲软持续，当前 ${brand.productCountTop100} 个 Top100 ASIN`
      };
    }
    return {
      result: "REVERTED",
      reason: `品牌已恢复至 ${brand.productCountTop100} 个 Top100 ASIN`
    };
  }

  return {
    result: brand.productCountTop100 > 0 ? "CONTINUING" : "UNCLEAR",
    reason: `品牌矩阵当前有 ${brand.productCountTop100} 个 Top100 ASIN`
  };
}

function continuingEvidenceReason(
  event: InsightEvent,
  snapshot: BestsellerRankSnapshot,
  price: number | null | undefined
): string | null {
  const eventPrice = event.evidence.priceAfter ?? null;
  const currentPrice = price ?? snapshot.currentPrice ?? null;
  if ((event.eventType === "PRICE_DROP" || event.eventType === "PRICE_NEW_LOW") && eventPrice !== null && currentPrice !== null && currentPrice <= eventPrice) {
    return `价格仍处于或低于事件时的 ${formatMoney(eventPrice)}`;
  }
  if (event.eventType === "COUPON_ADDED" && snapshot.couponText) {
    return "复盘快照中 Coupon 仍然存在";
  }
  if (event.eventType === "DEAL_ADDED" && snapshot.dealBadge) {
    return "复盘快照中 Deal 标识仍然存在";
  }
  const reviewCountAfter = event.evidence.reviewCountAfter ?? null;
  const currentReviewCount = snapshot.reviewCount ?? null;
  if (event.eventType === "REVIEW_SPIKE" && currentReviewCount !== null && reviewCountAfter !== null && currentReviewCount >= reviewCountAfter) {
    return `评论数仍处于或高于事件时的 ${reviewCountAfter}`;
  }
  return null;
}

function buildNote(
  date: string,
  event: InsightEvent,
  decision: ReviewDecision,
  context: { snapshot?: BestsellerRankSnapshot | null; price?: number | null; brand?: BrandMatrixSnapshot | null } = {}
): string {
  const target = event.asin ? `ASIN ${event.asin}` : event.brand ? `品牌 ${event.brand}` : "事件对象";
  const details = [
    `自动复盘 ${date}：${decision.result}。`,
    `${target}；${decision.reason}。`,
    `事件时 BSR ${formatRank(event.evidence.currentRank ?? null)}；当前 BSR ${formatRank(context.snapshot?.rank ?? null)}。`,
    context.price !== undefined ? `当前价格 ${formatMoney(context.price)}。` : null,
    context.brand ? `品牌 Top100 ASIN 数 ${context.brand.productCountTop100}。` : null
  ].filter((item): item is string => Boolean(item));
  return details.join(" ");
}

function formatRank(rank: number | null): string {
  return rank === null ? "暂无" : `#${rank}`;
}

function formatMoney(value: number | null): string {
  return value === null ? "暂无" : `$${Math.round(value * 100) / 100}`;
}
