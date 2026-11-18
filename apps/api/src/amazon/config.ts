import { normalizeAmazonMarketplaceHost } from "@amazon-monitor/shared";

export function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.floor(value)));
}

export function normalizeMarketplaceHost(marketplace: string): string {
  return normalizeAmazonMarketplaceHost(marketplace);
}

export function normalizeLocale(language: string | null): string {
  return (language || "en_US").replace("_", "-");
}

export function acceptLanguage(language: string | null): string {
  const locale = normalizeLocale(language);
  return `${locale},en;q=0.9`;
}

export function timeoutMs(): number {
  return intEnv("AMAZON_COLLECT_TIMEOUT_MS", 30000, 1000, 120000);
}

export function searchRetryCount(): number {
  return intEnv("AMAZON_COLLECT_SEARCH_RETRIES", 3, 1, 10);
}

export function searchRetryDelayMs(): number {
  return intEnv("AMAZON_COLLECT_SEARCH_RETRY_DELAY_MS", 2500, 0, 60000);
}

export function categoryRetryCount(): number {
  return intEnv("AMAZON_COLLECT_CATEGORY_RETRIES", 2, 1, 10);
}

export function detailTimeoutMs(): number {
  return intEnv("AMAZON_COLLECT_DETAIL_TIMEOUT_MS", 15000, 1000, 120000);
}

export function pageDelayMs(): number {
  return intEnv("AMAZON_COLLECT_PAGE_DELAY_MS", 5000, 0, 60000);
}

export function detailSettleMs(): number {
  return intEnv("AMAZON_COLLECT_DETAIL_SETTLE_MS", 300, 0, 10000);
}

export function bestSellerPageSize(): number {
  return intEnv("AMAZON_BESTSELLER_PAGE_SIZE", 50, 1, 100);
}

export function bestSellerExtraPages(): number {
  return intEnv("AMAZON_BESTSELLER_EXTRA_PAGES", 2, 0, 10);
}

export function bestSellerScrollPasses(): number {
  return intEnv("AMAZON_BESTSELLER_SCROLL_PASSES", 12, 1, 100);
}

export function bestSellerMinScrollPasses(): number {
  return intEnv("AMAZON_BESTSELLER_MIN_SCROLL_PASSES", 6, 0, 100);
}

export function bestSellerStablePasses(): number {
  return intEnv("AMAZON_BESTSELLER_STABLE_PASSES", 4, 1, 50);
}

export function bestSellerScrollDelayMs(): number {
  return intEnv("AMAZON_BESTSELLER_SCROLL_DELAY_MS", 700, 0, 10000);
}

export function bestSellerViewportWidth(): number {
  return intEnv("AMAZON_BESTSELLER_VIEWPORT_WIDTH", 1920, 320, 3840);
}

export function bestSellerViewportHeight(): number {
  return intEnv("AMAZON_BESTSELLER_VIEWPORT_HEIGHT", 1080, 320, 2160);
}

export function bestSellerDetailTopN(): number {
  return intEnv("AMAZON_BESTSELLER_DETAIL_TOP_N", 50, 0, 1000);
}

export function bestSellerPromoDetailTopN(): number {
  return intEnv("AMAZON_BESTSELLER_PROMO_DETAIL_TOP_N", 30, 0, 1000);
}

export function detailConcurrency(): number {
  return intEnv("AMAZON_COLLECT_DETAIL_CONCURRENCY", 3, 1, 10);
}

export function maxDetailProducts(): number {
  return intEnv("AMAZON_COLLECT_MAX_DETAIL_PRODUCTS", 9999, 0, 10000);
}

export function detailCacheMaxItems(): number {
  // Default 1000: cache is keyed by (parserVersion|date|marketplace|asin) and
  // the same ASIN reappears across multiple keywords/categories on the same
  // day — re-opening the detail page for it is pure waste. Collector
  // instances are module-level singletons, so the cache survives across
  // jobs within a worker run. Set to 0 to disable.
  return intEnv("AMAZON_COLLECT_DETAIL_CACHE_ITEMS", 1000, 0, 50000);
}

export function blockHeavyResources(): boolean {
  return process.env.AMAZON_COLLECT_BLOCK_RESOURCES !== "false";
}

export function blockCategoryResources(): boolean {
  return process.env.AMAZON_COLLECT_CATEGORY_BLOCK_RESOURCES !== "false";
}

export function blockCategoryImages(): boolean {
  return process.env.AMAZON_COLLECT_CATEGORY_BLOCK_IMAGES === "true";
}

export function waitForNetworkIdle(): boolean {
  return process.env.AMAZON_COLLECT_WAIT_NETWORK_IDLE === "true";
}

export function includeLanguageQuery(): boolean {
  return process.env.AMAZON_COLLECT_INCLUDE_LANGUAGE_PARAM === "true";
}

export function defaultZipCode(zipCode?: string | null): string {
  return zipCode?.trim() || process.env.AMAZON_ZIP_CODE?.trim() || "97201";
}

// ── Review VOC collection knobs ──────────────────────────────────────────────
// 评论页比搜索页更敏感：这里集中管理 review 采集的节奏与风控参数。

export function reviewTimeoutMs(): number {
  return intEnv("AMAZON_REVIEW_TIMEOUT_MS", 30000, 5000, 120000);
}

export function reviewRetryCount(): number {
  return intEnv("AMAZON_REVIEW_RETRIES", 2, 1, 10);
}

export function reviewRetryDelayMs(): number {
  return intEnv("AMAZON_REVIEW_RETRY_DELAY_MS", 10000, 0, 60000);
}

/** Delay between review list pages of the same product. */
export function reviewPageDelayMs(): number {
  return intEnv("AMAZON_REVIEW_PAGE_DELAY_MS", 8000, 0, 60000);
}

/** Max review list pages per product per run. One page is the latest 10 reviews. */
export function reviewMaxPages(): number {
  return intEnv("AMAZON_REVIEW_MAX_PAGES", 1, 1, 10);
}

/** Process-wide minimum spacing between review page navigations (risk control). */
export function reviewMinRequestIntervalMs(): number {
  return intEnv("AMAZON_REVIEW_MIN_REQUEST_INTERVAL_MS", 8000, 0, 600000);
}

/** Random jitter added on top of the minimum spacing, up to this many ms. */
export function reviewJitterMs(): number {
  return intEnv("AMAZON_REVIEW_JITTER_MS", 2000, 0, 30000);
}

/** Skip review collection when the product was synced within this TTL. */
export function reviewSyncTtlHours(): number {
  return intEnv("AMAZON_REVIEW_SYNC_TTL_HOURS", 12, 1, 720);
}

/** Per-product cooldown after a block is detected on its review page. */
export function reviewBlockedCooldownMs(): number {
  return intEnv("AMAZON_REVIEW_BLOCKED_COOLDOWN_MS", 15 * 60_000, 0, 24 * 60 * 60_000);
}

/**
 * After a block is detected, push every subsequent review navigation in this
 * process out by at least this long. Adaptive slow-down: once Amazon flags us,
 * keep a low profile instead of returning to the normal cadence immediately.
 */
export function reviewBlockPenaltyMs(): number {
  return intEnv("AMAZON_REVIEW_BLOCK_PENALTY_MS", 30_000, 0, 600_000);
}

/** Fractional jitter (± this ratio) applied to in-collector retry delays. */
export function reviewRetryJitterRatio(): number {
  const raw = Number(process.env.AMAZON_REVIEW_RETRY_JITTER_RATIO);
  return Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.2;
}

/** Consecutive blocked review jobs before the process-wide breaker trips. */
export function reviewBreakerThreshold(): number {
  return intEnv("AMAZON_REVIEW_BREAKER_THRESHOLD", 3, 1, 100);
}

/** How long the process-wide breaker pauses all review collection. */
export function reviewBreakerPauseMs(): number {
  return intEnv("AMAZON_REVIEW_BREAKER_PAUSE_MS", 30 * 60_000, 0, 24 * 60 * 60_000);
}

/** Concurrency for the collect-all-due-products CLI sweep. */
export function reviewCollectionConcurrency(): number {
  return intEnv("AMAZON_REVIEW_COLLECTION_CONCURRENCY", 1, 1, 5);
}
