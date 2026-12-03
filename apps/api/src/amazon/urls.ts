import type { KeywordMonitor } from "@amazon-monitor/shared";
import { includeLanguageQuery, normalizeLocale, normalizeMarketplaceHost } from "./config.js";

export function buildSearchUrl(keyword: KeywordMonitor, pageNo: number): string {
  const host = normalizeMarketplaceHost(keyword.marketplace);
  const search = new URL(`https://${host}/s`);
  search.searchParams.set("k", keyword.keyword);
  search.searchParams.set("page", String(pageNo));
  if (includeLanguageQuery() && keyword.language) {
    search.searchParams.set("language", normalizeLocale(keyword.language));
  }
  return search.toString();
}

export function buildBestSellerPageUrl(categoryUrl: string, pageNo: number): string {
  const url = new URL(categoryUrl);
  if (pageNo > 1) {
    url.searchParams.set("pg", String(pageNo));
  } else {
    url.searchParams.delete("pg");
  }
  return url.toString();
}

/**
 * Amazon product-reviews list URL for an ASIN. Only natural parameters are
 * used (recent sort, all reviewers, default page size) — the page shape a
 * normal browser produces, which keeps the request fingerprint boring.
 */
export function buildReviewPageUrl(
  marketplace: string,
  asin: string,
  pageNo: number,
  options: { filterByStar?: "critical" | "five_star"; sortBy?: "helpful" } = {}
): string {
  const host = normalizeMarketplaceHost(marketplace);
  const url = new URL(`https://${host}/product-reviews/${asin}/`);
  url.searchParams.set("sortBy", options.sortBy ?? "recent");
  url.searchParams.set("reviewerType", "all_reviews");
  if (options.filterByStar) {
    url.searchParams.set("filterByStar", options.filterByStar);
  }
  if (pageNo > 1) {
    url.searchParams.set("pageNumber", String(pageNo));
  }
  return url.toString();
}
