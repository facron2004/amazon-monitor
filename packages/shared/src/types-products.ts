import type { IceTypeTag, NullableNumber } from "./types-common.js";

/**
 * Star mix of a product's ratings, as the percentage each star level holds.
 *
 * Amazon renders this as the "customer reviews" histogram on the detail page;
 * it is the only public signal that separates "4.5 stars from 90% five-star"
 * from "4.5 stars from a bimodal 5/1 split", i.e. whether a rating is organic or
 * looks manipulated.
 */
export interface RatingDistribution {
  fiveStar: number;
  fourStar: number;
  threeStar: number;
  twoStar: number;
  oneStar: number;
}

export interface SerpProductInput {
  asin: string;
  title: string;
  brand: string | null;
  imageUrl: string;
  productUrl: string;
  currentPrice: NullableNumber;
  originalPrice?: NullableNumber;
  couponText: string | null;
  currency: string;
  rating: NullableNumber;
  reviewCount: NullableNumber;
  iceType?: IceTypeTag | null;
  isSponsored: boolean;
  isPrime: boolean;
  dealBadge: string | null;
  deliveryText: string | null;
  bsrRank?: NullableNumber;
  bsrCategory?: string | null;
  bsrText?: string | null;
  bestsellerRanks?: ProductRanking[];
  detailCollectedAt?: string | null;
  /**
   * Merchandising badge the search card carries — `Amazon's Choice`,
   * `Overall Pick`, `Best Seller`, `New Release`. Null when the card shows none.
   */
  cardBadge?: string | null;
  /**
   * Amazon's social proof line ("1K+ bought in past month") normalised to the
   * bucket's lower bound, so 1K becomes 1000. Null when the card has no line.
   */
  boughtInPastMonth?: NullableNumber;
  /** Buy-box seller / shipper line, e.g. "Sold by Acme and Fulfilled by Amazon." */
  sellerText?: string | null;
  /** Availability banner text, e.g. "In Stock" or "Only 3 left in stock". */
  availabilityText?: string | null;
  /** Star mix of the ratings histogram (percent per level), when the page shows it. */
  ratingDistribution?: RatingDistribution | null;
  /**
   * Listing-asset flags read from the product detail page: A+ module, product
   * video, and a brand-story module. `false` is a real observation ("the page
   * was read and has no A+ block"), `null`/undefined means not read.
   */
  hasAplusContent?: boolean | null;
  hasVideo?: boolean | null;
  hasBrandStory?: boolean | null;
  /** "Date first available" printed on the detail page, normalised to YYYY-MM-DD. */
  dateFirstAvailable?: string | null;
}

export interface SerpSnapshot extends SerpProductInput {
  id?: number;
  keywordId: number;
  keyword: string;
  marketplace: string;
  snapshotDate: string;
  pageNo: number;
  positionInPage: number;
  absoluteRank: number;
  organicRank: NullableNumber;
  sponsoredRank: NullableNumber;
  couponValue: NullableNumber;
  couponRate: NullableNumber;
  finalEstimatedPrice: NullableNumber;
  bsrRank: NullableNumber;
  bsrCategory: string | null;
  bsrText: string | null;
  bestsellerRanks: ProductRanking[];
  detailCollectedAt: string | null;
  dataSource?: string;
  lastSyncedAt?: string | null;
  syncStatus?: ProductSyncStatus;
  createdAt?: string;
}

/**
 * Per-page header captured from a keyword SERP, e.g.
 * "1-16 of over 10,000 results for "ice maker"".
 *
 * The total is the only public market-size figure Amazon prints, and the
 * per-page count explains how many pages a keyword needs for full coverage.
 */
export interface KeywordSerpSummary {
  id?: number;
  keywordId: number;
  keyword: string;
  marketplace: string;
  snapshotDate: string;
  pageNo: number;
  resultStart: NullableNumber;
  resultEnd: NullableNumber;
  resultTotal: NullableNumber;
  resultsPerPage: NullableNumber;
  resultText: string | null;
  createdAt?: string;
}

/** One date of SERP market size, derived from the per-page result headers. */
export interface KeywordMarketSizePoint {
  date: string;
  /** Total results printed by Amazon for that date. */
  total: NullableNumber;
  /** Results per page on that date. */
  perPage: NullableNumber;
  /** Number of captured pages for that date. */
  pages: number;
}

/** One day of SERP competition mix (ads, badges, coupons) for a keyword. */
export interface KeywordCompetitionPoint {
  date: string;
  cardCount: number;
  sponsoredCount: number;
  badgeCount: number;
  couponCount: number;
}

export interface KeywordMarketSizeResponse {
  keywordId: number;
  /** Oldest → newest. */
  points: KeywordMarketSizePoint[];
  /** Relative change between the first and last known totals; null when not computable. */
  changeRate: NullableNumber;
  /** Oldest → newest; empty when no snapshots carry competition fields. */
  competition: KeywordCompetitionPoint[];
}

export interface BestSellerProductInput {
  rank: number;
  asin: string;
  title: string;
  brand: string | null;
  imageUrl: string;
  productUrl: string;
  currentPrice: NullableNumber;
  originalPrice?: NullableNumber;
  couponText: string | null;
  currency: string;
  rating: NullableNumber;
  reviewCount: NullableNumber;
  iceType?: IceTypeTag | null;
  isPrime: boolean;
  dealBadge: string | null;
  bsrRank?: NullableNumber;
  bsrCategory?: string | null;
  /** Merchandising badge observed on the list card or detail page. */
  cardBadge?: string | null;
  /** "x+ bought in past month" social proof normalised to the bucket floor. */
  boughtInPastMonth?: NullableNumber;
  /** Buy-box seller / shipper line observed on the detail page. */
  sellerText?: string | null;
  /** Availability banner observed on the detail page. */
  availabilityText?: string | null;
  /** Star mix of the ratings histogram (percent per level), when the page shows it. */
  ratingDistribution?: RatingDistribution | null;
  /**
   * Listing-asset flags read from the product detail page: A+ module, product
   * video, and a brand-story module. `false` is a real observation ("the page
   * was read and has no A+ block"), `null`/undefined means not read.
   */
  hasAplusContent?: boolean | null;
  hasVideo?: boolean | null;
  hasBrandStory?: boolean | null;
  /** "Date first available" printed on the detail page, normalised to YYYY-MM-DD. */
  dateFirstAvailable?: string | null;
  /**
   * When the detail page was read for this row. Best-seller list cards do not
   * carry a badge, so a missing `cardBadge` is only "no badge" when this is set —
   * otherwise the field was never observed.
   */
  detailCollectedAt?: string | null;
}

export interface BestsellerRankSnapshot extends BestSellerProductInput {
  id?: number;
  categoryId: number;
  categoryName: string;
  marketplace: string;
  snapshotDate: string;
  couponValue: NullableNumber;
  couponRate: NullableNumber;
  finalEstimatedPrice: NullableNumber;
  bsrRank: NullableNumber;
  bsrCategory: string | null;
  competitorPoolStatus?: "active" | "ignored" | "missing";
  previousRank?: NullableNumber;
  sevenDayReferenceRank?: NullableNumber;
  sevenDayRankChange?: NullableNumber;
  firstListedDate?: string;
  daysListed?: number;
  isNewListing?: boolean;
  dataSource?: string;
  lastSyncedAt?: string | null;
  syncStatus?: ProductSyncStatus;
  createdAt?: string;
}

export interface ProductRanking {
  rank: number;
  category: string;
  url: string | null;
}

export type BsrSourceType = "category_bestseller" | "keyword_detail";

export type BsrRankChangeType = "new_entry" | "dropped" | "rank_up" | "rank_down" | "unchanged";

export interface BsrRankHistory {
  id?: number;
  snapshotDate: string;
  sourceType: BsrSourceType;
  sourceId: number | null;
  sourceName: string;
  marketplace: string;
  asin: string;
  title: string;
  brand: string | null;
  category: string;
  rank: number;
  rankUrl: string | null;
  productUrl: string | null;
  currentPrice: NullableNumber;
  parentRank: NullableNumber;
  isSpecificRank: boolean;
  createdAt?: string;
}

export interface BsrRankChange {
  snapshotDate: string;
  previousDate: string | null;
  sourceType: BsrSourceType;
  sourceId: number | null;
  sourceName: string;
  marketplace: string;
  category: string;
  asin: string;
  title: string;
  brand: string | null;
  currentRank: NullableNumber;
  previousRank: NullableNumber;
  rankChange: NullableNumber;
  changeType: BsrRankChangeType;
  productUrl: string | null;
  currentPrice: NullableNumber;
}

export type BsrSnapshotQualityStatus = "ok" | "partial" | "empty";

export interface BsrSnapshotQuality {
  id?: number;
  snapshotDate: string;
  sourceType: BsrSourceType;
  sourceId: number | null;
  sourceName: string;
  marketplace: string;
  category: string;
  expectedCount: NullableNumber;
  actualCount: number;
  uniqueAsinCount: number;
  uniqueRankCount: number;
  minRank: NullableNumber;
  maxRank: NullableNumber;
  qualityStatus: BsrSnapshotQualityStatus;
  issue: string | null;
  createdAt?: string;
}

export interface DecorateSnapshotInput {
  keywordId: number;
  keyword: string;
  marketplace: string;
  snapshotDate: string;
  pageNo: number;
  productsPerPage: number;
  products: SerpProductInput[];
}

export interface DecorateBestsellerInput {
  categoryId: number;
  categoryName: string;
  marketplace: string;
  snapshotDate: string;
  products: BestSellerProductInput[];
}

export const ownedProductStatuses = ["active", "paused", "archived"] as const;
export type OwnedProductStatus = (typeof ownedProductStatuses)[number];

export const productSyncStatuses = ["pending", "success", "partial", "failed", "manual"] as const;
export type ProductSyncStatus = (typeof productSyncStatuses)[number];

export interface ProductDataFreshness {
  dataSource: string;
  lastSyncedAt: string | null;
  syncStatus: ProductSyncStatus;
  syncError: string | null;
}

export interface OwnedProduct extends ProductDataFreshness {
  id: number;
  orgId: number;
  storeId: number | null;
  marketplace: string;
  sku: string;
  asin: string;
  brand: string | null;
  title: string;
  imageUrl: string | null;
  category: string | null;
  ownerId: number | null;
  status: OwnedProductStatus;
  createdAt: string;
  updatedAt: string;
}

export type OwnedProductDailyMetricField =
  | "sessions"
  | "pageViews"
  | "orders"
  | "unitsSold"
  | "salesAmount"
  | "buyBoxPercentage"
  | "conversionRate"
  | "rating"
  | "reviewCount"
  | "bsrRank"
  | "inventoryAvailable"
  | "inventoryDays"
  | "adSpend"
  | "adSales"
  | "acos"
  | "tacos"
  | "grossMargin"
  | "keywordRank";

export interface OwnedProductDailyMetricFieldSource extends ProductDataFreshness {
  dataSourceId?: number | null;
  syncRunId?: number | null;
}

export interface OwnedProductDailyMetric extends ProductDataFreshness {
  id: number;
  productId: number;
  date: string;
  sessions: NullableNumber;
  pageViews: NullableNumber;
  orders: NullableNumber;
  unitsSold: NullableNumber;
  salesAmount: NullableNumber;
  buyBoxPercentage: NullableNumber;
  conversionRate: NullableNumber;
  rating: NullableNumber;
  reviewCount: NullableNumber;
  bsrRank: NullableNumber;
  inventoryAvailable: NullableNumber;
  inventoryDays: NullableNumber;
  adSpend: NullableNumber;
  adSales: NullableNumber;
  acos: NullableNumber;
  tacos: NullableNumber;
  grossMargin: NullableNumber;
  keywordRank: NullableNumber;
  /** Present when one effective metric row intentionally combines field-level sources. */
  fieldSources?: Partial<Record<OwnedProductDailyMetricField, OwnedProductDailyMetricFieldSource>>;
  createdAt: string;
}

export interface SpApiProductSalesEvidence extends ProductDataFreshness {
  dataSourceId: number;
  syncRunId: number;
  businessDate: string;
  sessions: NullableNumber;
  pageViews: NullableNumber;
  orders: NullableNumber;
  unitsSold: NullableNumber;
  salesAmount: NullableNumber;
  buyBoxPercentage: NullableNumber;
  conversionRate: NullableNumber;
  currency: string;
}

export interface SpApiProductInventoryEvidence extends ProductDataFreshness {
  dataSourceId: number;
  syncRunId: number;
  observedAt: string | null;
  fulfillableQuantity: NullableNumber;
  reservedQuantity: NullableNumber;
  inboundQuantity: NullableNumber;
  unfulfillableQuantity: NullableNumber;
  totalQuantity: NullableNumber;
}

export interface SpApiProductEvidence {
  sales: SpApiProductSalesEvidence | null;
  inventory: SpApiProductInventoryEvidence | null;
}

export type ProductScoreLevel = "low" | "medium" | "high";

export interface ProductScoreDimension {
  key: string;
  label: string;
  score: number;
  weight: number;
  reason: string;
}

export interface ProductScore {
  productId: number;
  sku: string;
  asin: string;
  date: string | null;
  score: number;
  level: ProductScoreLevel;
  dimensions: ProductScoreDimension[];
  reasons: string[];
  freshness: ProductDataFreshness;
}

export interface OwnedProductListItem extends OwnedProduct {
  latestMetric: OwnedProductDailyMetric | null;
  spApiEvidence: SpApiProductEvidence;
  riskScore: ProductScore;
  opportunityScore: ProductScore;
}

export interface OwnedProductDetail extends OwnedProductListItem {
  metrics: OwnedProductDailyMetric[];
}

export interface CreateOwnedProductInput {
  orgId: number;
  storeId?: number | null;
  marketplace: string;
  sku: string;
  asin: string;
  brand?: string | null;
  title: string;
  imageUrl?: string | null;
  category?: string | null;
  ownerId?: number | null;
  status?: OwnedProductStatus;
  dataSource?: string;
  lastSyncedAt?: string | null;
  syncStatus?: ProductSyncStatus;
  syncError?: string | null;
}

export interface UpdateOwnedProductInput {
  storeId?: number | null;
  marketplace?: string;
  sku?: string;
  asin?: string;
  brand?: string | null;
  title?: string;
  imageUrl?: string | null;
  category?: string | null;
  ownerId?: number | null;
  status?: OwnedProductStatus;
  dataSource?: string;
  lastSyncedAt?: string | null;
  syncStatus?: ProductSyncStatus;
  syncError?: string | null;
}

export interface UpsertOwnedProductDailyMetricInput {
  productId: number;
  date: string;
  sessions?: NullableNumber;
  pageViews?: NullableNumber;
  orders?: NullableNumber;
  unitsSold?: NullableNumber;
  salesAmount?: NullableNumber;
  buyBoxPercentage?: NullableNumber;
  conversionRate?: NullableNumber;
  rating?: NullableNumber;
  reviewCount?: NullableNumber;
  bsrRank?: NullableNumber;
  inventoryAvailable?: NullableNumber;
  inventoryDays?: NullableNumber;
  adSpend?: NullableNumber;
  adSales?: NullableNumber;
  acos?: NullableNumber;
  tacos?: NullableNumber;
  grossMargin?: NullableNumber;
  keywordRank?: NullableNumber;
  dataSource?: string;
  lastSyncedAt?: string | null;
  syncStatus?: ProductSyncStatus;
  syncError?: string | null;
}
