import type { BestSellerProductInput, KeywordMonitor, SerpProductInput } from "@amazon-monitor/shared";
import { hasWeakBrandValue } from "./brand-quality.js";
import { defaultZipCode, detailCacheMaxItems, normalizeLocale, normalizeMarketplaceHost } from "./config.js";
import { preferCurrentPrice, resolveOriginalPrice, type DetailPayload } from "./detail-collector-page.js";

export type DetailRankCacheValue = DetailPayload & {
  detailCollectedAt: string;
  storeBrand?: string | null;
};

export type BestSellerDetailCacheValue = Pick<
  BestSellerProductInput,
  | "title"
  | "brand"
  | "couponText"
  | "dealBadge"
  | "rating"
  | "reviewCount"
  | "iceType"
  | "currentPrice"
  | "originalPrice"
  | "currency"
  | "bsrRank"
  | "bsrCategory"
  | "cardBadge"
  | "boughtInPastMonth"
  | "detailCollectedAt"
  | "sellerText"
  | "availabilityText"
  | "ratingDistribution"
  | "hasAplusContent"
  | "hasVideo"
  | "hasBrandStory"
  | "dateFirstAvailable"
>;

export function shouldCollectBestSellerDetails(product: BestSellerProductInput): boolean {
  return Boolean(product.productUrl);
}

export function applyCachedBestSellerDetails(
  product: BestSellerProductInput,
  cached: BestSellerDetailCacheValue | undefined
): BestSellerProductInput {
  return cached
    ? {
        ...product,
        title: cached.title || product.title,
        brand: cached.brand ?? product.brand,
        couponText: cached.couponText,
        dealBadge: cached.dealBadge,
        rating: cached.rating ?? product.rating,
        reviewCount: cached.reviewCount ?? product.reviewCount,
        iceType: cached.iceType ?? product.iceType,
        currentPrice: product.currentPrice ?? cached.currentPrice,
        originalPrice: product.originalPrice ?? cached.originalPrice,
        currency: product.currentPrice === null && cached.currency ? cached.currency : product.currency,
        bsrRank: cached.bsrRank ?? product.bsrRank,
        bsrCategory: cached.bsrCategory ?? product.bsrCategory,
        cardBadge: cached.cardBadge ?? product.cardBadge ?? null,
        boughtInPastMonth: cached.boughtInPastMonth ?? product.boughtInPastMonth ?? null,
        detailCollectedAt: cached.detailCollectedAt ?? product.detailCollectedAt ?? null,
        sellerText: cached.sellerText ?? product.sellerText ?? null,
        availabilityText: cached.availabilityText ?? product.availabilityText ?? null,
        ratingDistribution: cached.ratingDistribution ?? product.ratingDistribution ?? null,
        hasAplusContent: cached.hasAplusContent ?? product.hasAplusContent ?? null,
        hasVideo: cached.hasVideo ?? product.hasVideo ?? null,
        hasBrandStory: cached.hasBrandStory ?? product.hasBrandStory ?? null,
        dateFirstAvailable: cached.dateFirstAvailable ?? product.dateFirstAvailable ?? null
      }
    : product;
}

export function pickBestSellerDetail(product: BestSellerProductInput): BestSellerDetailCacheValue {
  return {
    title: product.title,
    brand: product.brand,
    couponText: product.couponText,
    dealBadge: product.dealBadge,
    rating: product.rating,
    reviewCount: product.reviewCount,
    iceType: product.iceType ?? null,
    currentPrice: product.currentPrice,
    originalPrice: product.originalPrice,
    currency: product.currency,
    bsrRank: product.bsrRank ?? null,
    bsrCategory: product.bsrCategory ?? null,
    cardBadge: product.cardBadge ?? null,
    boughtInPastMonth: product.boughtInPastMonth ?? null,
    detailCollectedAt: product.detailCollectedAt ?? null,
    sellerText: product.sellerText ?? null,
    availabilityText: product.availabilityText ?? null,
    ratingDistribution: product.ratingDistribution ?? null,
    hasAplusContent: product.hasAplusContent ?? null,
    hasVideo: product.hasVideo ?? null,
    hasBrandStory: product.hasBrandStory ?? null,
    dateFirstAvailable: product.dateFirstAvailable ?? null
  };
}

export function prioritizeDetailCollection<T extends { brand: string | null; title: string }>(products: T[]): T[] {
  const weakBrandProducts: T[] = [];
  const otherProducts: T[] = [];
  for (const product of products) {
    if (hasWeakBrandValue(product.brand, product.title)) {
      weakBrandProducts.push(product);
      continue;
    }
    otherProducts.push(product);
  }
  return [...weakBrandProducts, ...otherProducts];
}

export function needsDetailStoreBrand(product: Pick<SerpProductInput, "brand" | "title">, detail: DetailPayload): boolean {
  return Boolean(detail.storeUrl) && hasWeakBrandValue(detail.brand ?? product.brand, detail.title ?? product.title);
}

export function applySearchDetailRanks(product: SerpProductInput, detail: DetailRankCacheValue): SerpProductInput {
  const currentPrice = preferCurrentPrice(product.currentPrice, detail.currentPrice);
  const brand = detail.brand ?? product.brand;
  return {
    ...product,
    title: detail.title ?? product.title,
    brand: needsDetailStoreBrand(product, detail) ? detail.storeBrand ?? brand : brand,
    couponText: detail.couponText ?? product.couponText ?? null,
    dealBadge: detail.dealBadge ?? product.dealBadge ?? null,
    rating: detail.rating ?? product.rating,
    reviewCount: detail.reviewCount ?? product.reviewCount,
    iceType: detail.iceType ?? product.iceType ?? null,
    currentPrice,
    originalPrice: resolveOriginalPrice(product.originalPrice, detail.originalPrice, currentPrice),
    currency: product.currentPrice === null && detail.currency ? detail.currency : product.currency,
    bsrRank: detail.bsrRank,
    bsrCategory: detail.bsrCategory,
    bsrText: detail.bsrText,
    bestsellerRanks: detail.bestsellerRanks,
    cardBadge: detail.cardBadge ?? product.cardBadge ?? null,
    boughtInPastMonth: detail.boughtInPastMonth ?? product.boughtInPastMonth ?? null,
    sellerText: detail.sellerText ?? product.sellerText ?? null,
    availabilityText: detail.availabilityText ?? product.availabilityText ?? null,
    ratingDistribution: detail.ratingDistribution ?? product.ratingDistribution ?? null,
    hasAplusContent: detail.hasAplusContent ?? product.hasAplusContent ?? null,
    hasVideo: detail.hasVideo ?? product.hasVideo ?? null,
    hasBrandStory: detail.hasBrandStory ?? product.hasBrandStory ?? null,
    dateFirstAvailable: detail.dateFirstAvailable ?? product.dateFirstAvailable ?? null,
    detailCollectedAt: detail.detailCollectedAt
  };
}

export function rememberDetailRanks(cache: Map<string, DetailRankCacheValue>, key: string, detail: DetailRankCacheValue): void {
  const maxItems = detailCacheMaxItems();
  const previous = cache.get(key);
  if (maxItems <= 0 || (previous && previous.detailCollectedAt > detail.detailCollectedAt)) {
    return;
  }
  if (cache.size >= maxItems && !cache.has(key)) {
    const firstKey = cache.keys().next().value;
    if (firstKey) {
      cache.delete(firstKey);
    }
  }
  cache.set(key, detail);
}

const SEARCH_TRACKING_PARAMS = ["dib", "dib_tag", "keywords", "qid", "sr", "sp_csd", "spLa"];

export interface DetailCacheKeyScope {
  orgId?: number;
  deliveryScope?: "verified" | "unverified";
  deliveryVariant?: string;
}

/**
 * Cache key for a keyword detail read.
 *
 * `deliveryScope` records whether the browser context actually applied the
 * configured ZIP. A page read under Amazon's own location is still reusable
 * across jobs from the same egress, but it must never be mixed with a page read
 * under the requested ZIP — prices/BSR would silently swap markets.
 */
export function searchDetailCacheKey(
  keyword: KeywordMonitor,
  date: string,
  product: SerpProductInput,
  deliveryScope: "verified" | "unverified" = "verified"
): string {
  const host = normalizeMarketplaceHost(keyword.marketplace);
  return JSON.stringify([
    keyword.orgId, date, host, defaultZipCode(keyword.zipCode, keyword.marketplace), normalizeLocale(keyword.language),
    deliveryScope,
    product.asin, searchDetailUrlKey(product.productUrl, product.asin, host)
  ]);
}

export function searchDetailUrlKey(productUrl: string, asin: string, host: string): string {
  try {
    const url = new URL(productUrl);
    if (url.origin === `https://${host}`) {
      if (url.pathname.startsWith("/sspa/click")) {
        const embedded = url.searchParams.get("url");
        if (embedded) {
          const embeddedUrl = new URL(embedded, url.origin);
          const embeddedPath = /^(?:\/[^/]+)?\/dp\/([a-z\d]{10})(?:\/ref=[^/]+)?\/?$/i.exec(embeddedUrl.pathname);
          if (embeddedUrl.origin === url.origin && embeddedPath?.[1].toUpperCase() === asin.toUpperCase()) {
            embeddedUrl.pathname = `/dp/${asin.toUpperCase()}`;
            for (const param of SEARCH_TRACKING_PARAMS) embeddedUrl.searchParams.delete(param);
            return embeddedUrl.href;
          }
        }
        if (/^[a-z\d]{10}$/i.test(asin)) {
          return `https://${host}/dp/${asin.toUpperCase()}`;
        }
      }
      const detailPath = /^(?:\/[^/]+)?\/dp\/([a-z\d]{10})(?:\/ref=[^/]+)?\/?$/i.exec(url.pathname);
      if (detailPath?.[1].toUpperCase() === asin.toUpperCase()) {
        url.pathname = `/dp/${asin.toUpperCase()}`;
        for (const param of SEARCH_TRACKING_PARAMS) url.searchParams.delete(param);
        return url.href;
      }
    }
  } catch {
    // Keep the original key when the link cannot be parsed.
  }
  return productUrl;
}

export function detailCacheKey(
  date: string,
  marketplace: string,
  asin: string,
  variantOrScope: string | DetailCacheKeyScope = ""
): string {
  // Version 11: "date first available" joined the cached detail value.
  const parserVersion = "v11";
  if (typeof variantOrScope === "string") {
    const suffix = variantOrScope ? `|${variantOrScope}` : "";
    return `${parserVersion}|${date}|${normalizeMarketplaceHost(marketplace)}|${asin}${suffix}`;
  }
  const parts = [
    parserVersion,
    variantOrScope.orgId !== undefined ? `org:${variantOrScope.orgId}` : "",
    date,
    normalizeMarketplaceHost(marketplace),
    asin,
    variantOrScope.deliveryScope ?? "",
    variantOrScope.deliveryVariant ?? ""
  ].filter(Boolean);
  return parts.join("|");
}

/**
 * Insert into a shared category detail cache, evicting the oldest entry once the
 * configured cap is exceeded. Mirrors `rememberDetailRanks` for the best-seller
 * cache so a process-wide map cannot grow without bound.
 */
export function rememberBestSellerDetail(
  cache: Map<string, BestSellerDetailCacheValue>,
  key: string,
  value: BestSellerDetailCacheValue
): void {
  const maxItems = detailCacheMaxItems();
  if (maxItems <= 0) return;
  cache.set(key, value);
  while (cache.size > maxItems) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cache.delete(oldest.value);
  }
}
