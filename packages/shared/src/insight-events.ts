import type { StrategyTag } from "./strategy-tags.js";
import type {
  ActionEvidenceMovementFilter,
  ActionStageFilter,
  ActionScoreDriverFilter,
  ReviewCadenceBucketKey
} from "./insight-event-derived-filters.js";

export const insightEventTypes = [
  "NEW_TOP100_ENTRY",
  "NEW_TOP50_ENTRY",
  "NEW_TOP20_ENTRY",
  "RANK_SURGE",
  "RANK_DROP",
  "DROPPED_FROM_TOP100",
  "PRICE_DROP",
  "PRICE_NEW_LOW",
  "COUPON_ADDED",
  "COUPON_REMOVED",
  "DEAL_ADDED",
  "DEAL_REMOVED",
  "REVIEW_SPIKE",
  "RATING_DROP",
  "LISTING_CHANGED",
  "INVENTORY_STOCKOUT_RISK",
  "ADS_ACOS_SPIKE",
  "REVIEW_NEGATIVE_CLUSTER",
  "LISTING_HEALTH_LOW",
  "KEYWORD_PAGE_DROP",
  "OWNED_RATING_DROP",
  "NEW_PRODUCT_BREAKOUT",
  "BADGE_CHANGED",
  "RATING_STRUCTURE_SHIFT",
  "PURCHASE_SURGE",
  "LISTING_ASSET_UPGRADE",
  "LOW_REVIEW_HIGH_RANK",
  "BRAND_MATRIX_SURGE",
  "BRAND_MATRIX_DROP",
  "CORE_COMPETITOR_RISK",
  "ADS_PRESSURE_RISING",
  "BRAND_CONCENTRATION_SURGE"
] as const;

export type InsightEventType = (typeof insightEventTypes)[number];

export const insightEventLevels = ["P0", "P1", "P2"] as const;
export type InsightEventLevel = (typeof insightEventLevels)[number];

export const insightEventStatuses = ["TODO", "WATCHING", "FOLLOWED", "IGNORED", "REVIEW_PENDING", "REVIEWED", "CONVERTED_TO_TASK"] as const;
export type InsightEventStatus = (typeof insightEventStatuses)[number];

export const insightScoreLevels = ["S", "A", "B", "C", "D"] as const;
export type InsightScoreLevel = (typeof insightScoreLevels)[number];

export const insightEventSortKeys = ["score", "level", "rankChange", "reviewChange", "createdAt"] as const;
export type InsightEventSortKey = (typeof insightEventSortKeys)[number];

export const attributionTags = [
  "PRICE_DRIVEN",
  "COUPON_DRIVEN",
  "DEAL_DRIVEN",
  "REVIEW_DRIVEN",
  "NEW_PRODUCT_PUSH",
  "BRAND_MATRIX_PUSH",
  "PROMO_END_DROP",
  "ORGANIC_STRENGTH",
  "NO_CLEAR_DRIVER"
] as const;
export type AttributionTag = (typeof attributionTags)[number];

export const insightReviewResults = ["CONFIRMED", "REVERTED", "CONTINUING", "FAILED", "UNCLEAR"] as const;
export type InsightReviewResult = (typeof insightReviewResults)[number];

export const asinWatchLevels = ["CORE", "NORMAL", "POTENTIAL", "IGNORED"] as const;
export type AsinWatchLevel = (typeof asinWatchLevels)[number];

// 中文标签集中维护，避免前后端及不同组件之间出现多份平行副本
// (之前的 eventTypeLabels / attributionLabel 在 4 个文件中重复)。前端消费方:
//   apps/web/src/components/ActionCenterPanel.vue            (statusLabels)
//   apps/web/src/components/action-center/InsightEventList.vue (statusLabels)
//   apps/web/src/components/action-center/WatchStateSelector.vue (watchLevelLabels)
//   apps/web/src/components/action-center/AttributionTags.vue  (本地硬编码,后续再上提)
// 后端消费方:
//   apps/api/src/reports/insight-report.ts                    (statusLabels + reviewResultLabels)
export const insightEventTypeLabels: Record<InsightEventType, string> = {
  RATING_DROP: "评分下降",
  LISTING_CHANGED: "Listing 变化",
  INVENTORY_STOCKOUT_RISK: "库存断货风险",
  ADS_ACOS_SPIKE: "广告 ACOS 异常",
  REVIEW_NEGATIVE_CLUSTER: "Review 负面聚类",
  LISTING_HEALTH_LOW: "Listing 健康分过低",
  KEYWORD_PAGE_DROP: "核心词掉出首页",
  OWNED_RATING_DROP: "自营 SKU 评分下降",
  NEW_TOP100_ENTRY: "新进 Top100",
  NEW_TOP50_ENTRY: "新进 Top50",
  NEW_TOP20_ENTRY: "新进 Top20",
  RANK_SURGE: "排名快速上升",
  RANK_DROP: "排名快速下滑",
  DROPPED_FROM_TOP100: "跌出 Top100",
  PRICE_DROP: "价格下降",
  PRICE_NEW_LOW: "价格新低",
  COUPON_ADDED: "新增 Coupon",
  COUPON_REMOVED: "取消 Coupon",
  DEAL_ADDED: "新增 Deal",
  DEAL_REMOVED: "取消 Deal",
  REVIEW_SPIKE: "Review 增长异常",
  NEW_PRODUCT_BREAKOUT: "新品黑马",
  BADGE_CHANGED: "推荐位变化",
  RATING_STRUCTURE_SHIFT: "评分结构变化",
  PURCHASE_SURGE: "销量热度跃升",
  LISTING_ASSET_UPGRADE: "Listing 资产升级",
  LOW_REVIEW_HIGH_RANK: "低评论高排名",
  BRAND_MATRIX_SURGE: "品牌矩阵上攻",
  BRAND_MATRIX_DROP: "品牌矩阵下滑",
  CORE_COMPETITOR_RISK: "核心竞品威胁",
  ADS_PRESSURE_RISING: "广告位挤压",
  BRAND_CONCENTRATION_SURGE: "品牌集中度上升"
};

export const attributionTagLabels: Record<AttributionTag, string> = {
  PRICE_DRIVEN: "价格驱动",
  COUPON_DRIVEN: "Coupon 驱动",
  DEAL_DRIVEN: "Deal 驱动",
  REVIEW_DRIVEN: "Review 增长驱动",
  NEW_PRODUCT_PUSH: "新品强推",
  BRAND_MATRIX_PUSH: "品牌矩阵上攻",
  PROMO_END_DROP: "活动结束回落",
  ORGANIC_STRENGTH: "疑似自然转化增强",
  NO_CLEAR_DRIVER: "暂无明显驱动"
};

export const insightEventStatusLabels: Record<InsightEventStatus, string> = {
  TODO: "待处理",
  WATCHING: "观察中",
  FOLLOWED: "已跟进",
  IGNORED: "已忽略",
  REVIEW_PENDING: "待复盘",
  REVIEWED: "已复盘",
  CONVERTED_TO_TASK: "已转化为任务"
};

export const insightReviewResultLabels: Record<InsightReviewResult, string> = {
  CONFIRMED: "判断成立",
  REVERTED: "短期冲榜后回落",
  CONTINUING: "仍在持续",
  FAILED: "机会消失",
  UNCLEAR: "数据不足"
};

export const asinWatchLevelLabels: Record<AsinWatchLevel, string> = {
  CORE: "核心竞品",
  NORMAL: "普通竞品",
  POTENTIAL: "潜在竞品",
  IGNORED: "已忽略"
};

export interface InsightEvidence {
  sourceEventKey?: string;
  sourceEventType?: string;
  marketplace: string;
  categoryName?: string | null;
  productUrl?: string | null;
  imageUrl?: string | null;
  title?: string | null;
  productId?: number | null;
  sku?: string | null;
  ruleId?: string | null;
  keyword?: string | null;
  keywordPriority?: import("./types-monitors.js").KeywordPriority | null;
  currentMetricDate?: string | null;
  previousMetricDate?: string | null;
  campaignId?: string | null;
  campaignName?: string | null;
  inventoryAvailable?: number | null;
  inventoryDays?: number | null;
  dailySalesVelocity?: number | null;
  acos?: number | null;
  targetAcos?: number | null;
  acosOverTargetPct?: number | null;
  listingHealthScore?: number | null;
  negativeReviewCount?: number | null;
  topNegativeTopic?: string | null;
  topNegativeTopicShare?: number | null;
  currentRank?: number | null;
  previousRank?: number | null;
  rankChange?: number | null;
  priceBefore?: number | null;
  priceAfter?: number | null;
  priceChangeRate?: number | null;
  reviewCountBefore?: number | null;
  reviewCountAfter?: number | null;
  reviewCountChange?: number | null;
  ratingBefore?: number | null;
  ratingAfter?: number | null;
  ratingChange?: number | null;
  titleBefore?: string | null;
  titleAfter?: string | null;
  imageUrlBefore?: string | null;
  imageUrlAfter?: string | null;
  listingChangedFields?: Array<"title" | "mainImage">;
  couponBefore?: string | null;
  couponAfter?: string | null;
  dealType?: string | null;
  badgeBefore?: string | null;
  badgeAfter?: string | null;
  fiveStarShareBefore?: number | null;
  fiveStarShareAfter?: number | null;
  boughtInPastMonthBefore?: number | null;
  boughtInPastMonthAfter?: number | null;
  brandRisingCount?: number | null;
  brandNewEntryCount?: number | null;
  brandDroppedCount?: number | null;
  brandRankDownCount?: number | null;
  brandTop100Count?: number | null;
  brandTop100ShareChange?: number | null;
  priceLowWindow?: "T30" | "T60" | "T90" | "ALL" | null;
  isCoreCompetitor?: boolean;
  coreCompetitorRising3Days?: boolean;
  strategyTags?: StrategyTag[];
  evidenceItems: string[];
}

export interface InsightScoreBreakdown {
  rankingScore: number;
  productScore: number;
  promoScore: number;
  brandScore: number;
  riskScore: number;
  reasons: string[];
}

export interface InsightEvent {
  id: string;
  orgId: number;
  eventDate: string;
  asin: string | null;
  brand: string | null;
  categoryId: number | null;
  keywordId: number | null;
  eventType: InsightEventType;
  eventLevel: InsightEventLevel;
  eventTitle: string;
  eventSummary: string;
  attributionTags: AttributionTag[];
  evidence: InsightEvidence;
  scoreTotal: number;
  scoreLevel: InsightScoreLevel;
  scoreBreakdown: InsightScoreBreakdown;
  suggestedAction: string;
  status: InsightEventStatus;
  assignee: string | null;
  reviewDueDate: string | null;
  reviewResult: InsightReviewResult | null;
  userNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InsightEventNote {
  id: string;
  eventId: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface InsightEventInput extends Omit<InsightEvent, "orgId" | "assignee" | "createdAt" | "updatedAt"> {
  orgId?: number;
  assignee?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface InsightEventListParams {
  orgId?: number;
  date?: string;
  reviewedOnDate?: boolean;
  status?: InsightEventStatus;
  level?: InsightEventLevel;
  eventType?: InsightEventType;
  reviewResult?: InsightReviewResult;
  categoryId?: number;
  keywordId?: number;
  brand?: string;
  asin?: string;
  assignee?: string;
  attributionTag?: AttributionTag;
  evidenceMovement?: ActionEvidenceMovementFilter;
  reviewCadence?: ReviewCadenceBucketKey;
  actionStage?: ActionStageFilter;
  scoreDriver?: ActionScoreDriverFilter;
  strategyTag?: StrategyTag;
  sortBy?: InsightEventSortKey;
  unassignedOnly?: boolean;
  coreOnly?: boolean;
  newBreakoutOnly?: boolean;
  limit?: number;
  offset?: number;
}

export interface TopInsightFilters {
  marketplace?: string;
  categoryName?: string;
  brand?: string;
  assignee?: string;
}

export interface TopInsightFilterOptions {
  marketplaces: string[];
  categoryNames: string[];
  brands: string[];
  assignees: string[];
}

export interface InsightEventTrendPoint {
  date: string;
  totalCount: number;
  openCount: number;
  closedCount: number;
  reviewDueCount: number;
  p0Count: number;
  reviewedCount: number;
  validatedCount: number;
}

export interface AsinWatchState {
  orgId: number;
  asin: string;
  watchLevel: AsinWatchLevel;
  watchReason: string | null;
  firstWatchDate: string;
  lastEventDate: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AsinWatchStateInput extends Omit<AsinWatchState, "orgId" | "createdAt" | "updatedAt"> {
  orgId?: number;
  createdAt?: string;
  updatedAt?: string;
}
