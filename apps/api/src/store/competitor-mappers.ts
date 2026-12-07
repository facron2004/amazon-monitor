import { inferIceType, normalizeAmazonMarketplaceHost, selectSpecificBestsellerRank } from "@amazon-monitor/shared";
import type {
  BsrSourceType,
  CompetitorActionInsight,
  CompetitorFolder,
  CompetitorPoolItem,
  CompetitorTier,
  ProductRanking,
  RatingDistribution
} from "@amazon-monitor/shared";
import { flagFromInt, parseJsonArray, parseJsonObject } from "./json-utils.js";

export interface ActionInsightRow {
  id: number;
  insight_date: string;
  previous_date: string | null;
  source_type: BsrSourceType;
  source_id: number | null;
  source_name: string;
  marketplace: string;
  category: string;
  asin: string | null;
  brand: string | null;
  title: string | null;
  insight_type: CompetitorActionInsight["insightType"];
  confidence: CompetitorActionInsight["confidence"];
  current_rank: number | null;
  previous_rank: number | null;
  rank_change: number | null;
  price: number | null;
  product_url: string | null;
  evidence: string;
  inferred_action: string;
  suggested_response: string;
  created_at: string;
}

export function mapActionInsight(row: ActionInsightRow): CompetitorActionInsight {
  return {
    id: row.id,
    insightDate: row.insight_date,
    previousDate: row.previous_date,
    sourceType: row.source_type,
    sourceId: row.source_id,
    sourceName: row.source_name,
    marketplace: row.marketplace,
    category: row.category,
    asin: row.asin,
    brand: row.brand,
    title: row.title,
    insightType: row.insight_type,
    confidence: row.confidence,
    currentRank: row.current_rank,
    previousRank: row.previous_rank,
    rankChange: row.rank_change,
    price: row.price,
    productUrl: row.product_url,
    evidence: row.evidence,
    inferredAction: row.inferred_action,
    suggestedResponse: row.suggested_response,
    createdAt: row.created_at
  };
}

export interface CompetitorFolderRow {
  keyword_id: number;
  keyword: string;
  marketplace: string;
  competitor_count: number;
  latest_snapshot_date: string | null;
}

export function mapCompetitorFolder(row: CompetitorFolderRow): CompetitorFolder {
  return {
    keywordId: row.keyword_id,
    keyword: row.keyword,
    marketplace: row.marketplace,
    competitorCount: row.competitor_count,
    latestSnapshotDate: row.latest_snapshot_date
  };
}

export interface CompetitorRow {
  id: number;
  org_id: number;
  asin: string;
  marketplace: string;
  title: string;
  brand: string | null;
  image_url: string;
  first_seen_keyword: string;
  first_seen_date: string;
  last_seen_date: string;
  appear_keyword_count: number;
  best_rank: number | null;
  latest_rank: number | null;
  lowest_price: number | null;
  latest_price: number | null;
  latest_review_count: number | null;
  latest_product_url: string | null;
  coupon_text: string | null;
  deal_badge: string | null;
  latest_bsr_rank: number | null;
  latest_bsr_category: string | null;
  latest_bsr_text: string | null;
  latest_bestseller_ranks_json: string | null;
  card_badge?: string | null;
  bought_in_past_month?: number | null;
  seller_text?: string | null;
  availability_text?: string | null;
  rating_distribution_json?: string | null;
  has_aplus_content?: number | null;
  has_video?: number | null;
  has_brand_story?: number | null;
  date_first_available?: string | null;
  source_type: CompetitorPoolItem["sourceType"] | null;
  first_seen_source: string | null;
  latest_category_name: string | null;
  latest_category_rank: number | null;
  ice_type: CompetitorPoolItem["iceType"] | null;
  competitor_tier: CompetitorTier | null;
  competitor_reasons_json: string | null;
  is_key_competitor: number;
  status: number;
  created_at: string;
  updated_at: string;
}

export function mapCompetitor(row: CompetitorRow): CompetitorPoolItem {
  const latestBestsellerRanks = parseJsonArray<ProductRanking>(row.latest_bestseller_ranks_json);
  const specificBsr = selectSpecificBestsellerRank(latestBestsellerRanks);
  return {
    id: row.id,
    orgId: row.org_id,
    asin: row.asin,
    marketplace: row.marketplace,
    title: row.title,
    brand: row.brand,
    imageUrl: row.image_url,
    firstSeenKeyword: row.first_seen_keyword,
    firstSeenDate: row.first_seen_date,
    lastSeenDate: row.last_seen_date,
    appearKeywordCount: row.appear_keyword_count,
    bestRank: row.best_rank,
    latestRank: row.latest_rank,
    lowestPrice: row.lowest_price,
    latestPrice: row.latest_price,
    latestReviewCount: row.latest_review_count,
    latestProductUrl: row.latest_product_url ?? amazonProductUrl(row.marketplace, row.asin),
    couponText: row.coupon_text,
    dealBadge: row.deal_badge,
    latestBsrRank: specificBsr?.rank ?? row.latest_bsr_rank,
    latestBsrCategory: specificBsr?.category ?? row.latest_bsr_category,
    latestBsrText: row.latest_bsr_text,
    latestBestsellerRanks,
    cardBadge: row.card_badge ?? null,
    boughtInPastMonth: row.bought_in_past_month ?? null,
    sellerText: row.seller_text ?? null,
    availabilityText: row.availability_text ?? null,
    ratingDistribution: parseJsonObject<RatingDistribution>(row.rating_distribution_json),
    // Detail-page facts. The columns are tri-state in SQLite (0 / 1 / NULL), and
    // NULL means "the detail page was never read" — dropping them here made the
    // drawer's A+/video/brand-story chips permanently unknown and the pool's
    // "新品 / 上架时间" column permanently empty.
    hasAplusContent: flagFromInt(row.has_aplus_content),
    hasVideo: flagFromInt(row.has_video),
    hasBrandStory: flagFromInt(row.has_brand_story),
    dateFirstAvailable: row.date_first_available ?? null,
    sourceType: normalizeCompetitorSourceType(row.source_type),
    firstSeenSource: row.first_seen_source,
    latestCategoryName: row.latest_category_name,
    latestCategoryRank: row.latest_category_rank,
    iceType: row.ice_type ?? inferIceType(row.title),
    competitorTier: normalizeCompetitorTier(row.competitor_tier),
    competitorReasons: parseJsonArray<string>(row.competitor_reasons_json),
    isKeyCompetitor: Boolean(row.is_key_competitor),
    status: row.status === 1 ? "active" : "ignored",
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

/**
 * Canonical product page for a competitor-pool row.
 *
 * `marketplace` is the Amazon host the row was collected from (`amazon.com`,
 * `www.amazon.de`, or a market code such as `DE`), so a hard-coded US fallback
 * pointed every non-US competitor at the wrong storefront. The host goes
 * through `normalizeAmazonMarketplaceHost`, which is the same normalisation the
 * write paths use — including its `amazon.com -> www.amazon.com` rewrite, so
 * US rows keep producing exactly the URL they produced before.
 *
 * Legacy / unrecognised `marketplace` values (an arbitrary host, an empty
 * string) keep the historical `https://www.amazon.com/dp/<asin>` result instead
 * of throwing inside a read path.
 */
export function amazonProductUrl(marketplace: string | null | undefined, asin: string): string {
  return `https://${amazonStorefrontHost(marketplace)}/dp/${asin}`;
}

export function amazonStorefrontHost(marketplace: string | null | undefined): string {
  const candidate = marketplace?.trim();
  if (candidate) {
    try {
      return normalizeAmazonMarketplaceHost(candidate);
    } catch {
      // Fall through: read paths must not throw on legacy marketplace values.
    }
  }
  return "www.amazon.com";
}

export function normalizeCompetitorSourceType(value: string | null): CompetitorPoolItem["sourceType"] {
  return value === "category" || value === "hybrid" || value === "keyword" || value === "manual" ? value : "keyword";
}

export function normalizeCompetitorTier(value: string | null): CompetitorTier {
  return value === "core" || value === "rising" || value === "activity" || value === "watch" ? value : "watch";
}
