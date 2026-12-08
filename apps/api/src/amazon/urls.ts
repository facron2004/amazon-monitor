import { assertAmazonNavigationUrl, type KeywordMonitor } from "@amazon-monitor/shared";
import { includeLanguageQuery, normalizeLocale, normalizeMarketplaceHost } from "./config.js";

export function buildSearchUrl(keyword: KeywordMonitor, pageNo: number): string {
  const host = normalizeMarketplaceHost(keyword.marketplace);
  const search = new URL(`https://${host}/s`);
  search.searchParams.set("k", keyword.keyword);
  search.searchParams.set("page", String(pageNo));
  if (includeLanguageQuery() && keyword.language) {
    search.searchParams.set("language", normalizeLocale(keyword.language).replace(/-/g, "_"));
  }
  return search.toString();
}

/**
 * Best Sellers list URL for one category page.
 *
 * `categoryUrl` is the only URL in the collector that comes straight from a
 * stored row. It is validated when a monitor is created, but the collector is
 * the component that hands it to a browser, so it re-checks the host here:
 * a value that reached the store through another path (agent tool, import,
 * restored backup, hand-edited row) must never make Playwright load a
 * non-Amazon origin.
 */
export function buildBestSellerPageUrl(categoryUrl: string, pageNo: number): string {
  assertAmazonNavigationUrl(categoryUrl, "categoryUrl");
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
  // Encoded as a single path segment: an ASIN can never add a path, query or
  // fragment to the request even if a corrupt row contains separators.
  const url = new URL(`https://${host}/product-reviews/${encodeURIComponent(asin)}/`);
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
