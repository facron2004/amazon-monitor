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
  const trimmed = language?.trim();
  return (trimmed || "en_US").replace(/_/g, "-");
}

export function acceptLanguage(language: string | null): string {
  const locale = normalizeLocale(language);
  const [rawBase] = locale.split("-");
  const base = rawBase?.toLowerCase();
  const parts = [locale];
  if (base && base !== locale.toLowerCase()) {
    parts.push(`${base};q=0.9`);
    if (base !== "en") {
      parts.push("en;q=0.8");
    }
  } else if (base && base !== "en") {
    parts.push("en;q=0.9");
  }
  return parts.join(",");
}

const LOCALE_BY_MARKETPLACE_CODE: Record<string, string> = {
  US: "en-US",
  CA: "en-CA",
  UK: "en-GB",
  GB: "en-GB",
  DE: "de-DE",
  FR: "fr-FR",
  IT: "it-IT",
  ES: "es-ES",
  JP: "ja-JP",
  AU: "en-AU",
  MX: "es-MX",
  BR: "pt-BR",
  NL: "nl-NL",
  SE: "sv-SE",
  PL: "pl-PL",
  SG: "en-SG",
  IN: "en-IN",
  AE: "en-AE",
  SA: "ar-SA",
  TR: "tr-TR",
  BE: "fr-BE",
  EG: "ar-EG"
};

/** Longest suffixes first so `.com.au`/`.com.mx` do not match `.com`. */
const LOCALE_BY_HOST_SUFFIX: ReadonlyArray<readonly [string, string]> = [
  ["amazon.com.au", "en-AU"],
  ["amazon.com.mx", "es-MX"],
  ["amazon.com.br", "pt-BR"],
  ["amazon.com.tr", "tr-TR"],
  ["amazon.co.uk", "en-GB"],
  ["amazon.co.jp", "ja-JP"],
  ["amazon.ca", "en-CA"],
  ["amazon.de", "de-DE"],
  ["amazon.fr", "fr-FR"],
  ["amazon.it", "it-IT"],
  ["amazon.es", "es-ES"],
  ["amazon.nl", "nl-NL"],
  ["amazon.se", "sv-SE"],
  ["amazon.pl", "pl-PL"],
  ["amazon.sg", "en-SG"],
  ["amazon.in", "en-IN"],
  ["amazon.ae", "en-AE"],
  ["amazon.sa", "ar-SA"],
  ["amazon.be", "fr-BE"],
  ["amazon.eg", "ar-EG"],
  ["amazon.com", "en-US"]
];

/** Maps a marketplace code or Amazon host/URL to its primary BCP-47 locale. */
export function marketplaceLocale(marketplace: string): string {
  const trimmed = marketplace.trim();
  if (!trimmed) return "en-US";
  if (trimmed.length <= 2) {
    return LOCALE_BY_MARKETPLACE_CODE[trimmed.toUpperCase()] ?? "en-US";
  }
  const lower = trimmed.toLowerCase();
  for (const [suffix, locale] of LOCALE_BY_HOST_SUFFIX) {
    if (lower.includes(suffix)) return locale;
  }
  return "en-US";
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

// ── Search result lazy-load knobs ────────────────────────────────────────────
// Amazon's search page renders the first batch of cards into the initial HTML
// and appends the rest as the viewport approaches the end of the list. The
// collector used to read the DOM once, right after the first card appeared, so
// a page that server-rendered 16 of 48 cards silently stored only those 16.

/** How many cards a full SERP page is expected to expose; stops scrolling once reached. */
export function searchExpectedCards(): number {
  return intEnv("AMAZON_SEARCH_EXPECTED_CARDS", 48, 1, 200);
}

/** Upper bound of scroll passes per SERP page. 0 disables lazy-load scrolling. */
export function searchScrollPasses(): number {
  return intEnv("AMAZON_SEARCH_SCROLL_PASSES", 8, 0, 40);
}

/** Pause after each scroll pass so lazy batches can render. */
export function searchScrollDelayMs(): number {
  return intEnv("AMAZON_SEARCH_SCROLL_DELAY_MS", 500, 0, 10000);
}

/** Consecutive passes without new cards before the page counts as fully loaded. */
export function searchStablePasses(): number {
  return intEnv("AMAZON_SEARCH_STABLE_PASSES", 2, 1, 20);
}

/**
 * Navigation wait condition for product detail pages.
 *
 * `domcontentloaded` (default) is the historical behaviour: the whole HTML has
 * been parsed and deferred scripts ran, so price/BSR/badge blocks exist. `commit`
 * returns as soon as the response starts and is paired with a selector wait;
 * it is exposed for measurement (see `npm run diagnose:collection`) because
 * detail navigation dominates job runtime.
 */
/**
 * Whether a launched browser may stay warm between collection jobs.
 *
 * Reuse trades a fresh process per job for about a second of launch time. It is
 * disabled when a proxy pool hands out a different egress per launch, because a
 * reused browser would silently keep the previous proxy.
 */
/**
 * Detail-page retry memory: after this many consecutive failures for one ASIN,
 * skip its detail page for the cooldown window instead of paying the page load
 * again on every collection run.
 */
export function detailRetryFailureThreshold(): number {
  return intEnv("AMAZON_DETAIL_RETRY_FAILURES", 2, 1, 20);
}

export function detailRetryCooldownHours(): number {
  return intEnv("AMAZON_DETAIL_RETRY_COOLDOWN_HOURS", 24, 1, 720);
}

export function browserReuseEnabled(): boolean {
  if (process.env.AMAZON_BROWSER_REUSE === "false") return false;
  if (process.env.AMAZON_COLLECT_PROXIES?.trim()) return false;
  if (process.env.AMAZON_COLLECT_PROXY_API?.trim()) return false;
  return true;
}

/** How long an idle warm browser stays alive before it is closed. */
export function browserIdleCloseMs(): number {
  return intEnv("AMAZON_BROWSER_IDLE_MS", 60_000, 5_000, 600_000);
}

/** Max acquisitions served by one warm browser before rotation (0 disables). */
export function browserMaxUses(): number {
  return intEnv("AMAZON_BROWSER_MAX_USES", 50, 0, 10_000);
}

/** Max age in ms for a warm browser before rotation (0 disables). */
export function browserMaxAgeMs(): number {
  return intEnv("AMAZON_BROWSER_MAX_AGE_MS", 30 * 60_000, 0, 24 * 60 * 60_000);
}

/** Cooldown applied to a failing static proxy before half-open recovery (0 disables recovery). */
export function proxyCooldownMs(): number {
  return intEnv("AMAZON_COLLECT_PROXY_COOLDOWN_MS", 120_000, 0, 24 * 60 * 60_000);
}

/** Max lifetime of a cached dynamic proxy fetched from `AMAZON_COLLECT_PROXY_API` (0 disables TTL). */
export function proxyDynamicTtlMs(): number {
  return intEnv("AMAZON_COLLECT_PROXY_TTL_MS", 300_000, 0, 24 * 60 * 60_000);
}

/** When true and proxies are configured, exhaustion throws `ProxyPoolExhaustedError` instead of falling back to direct egress. */
export function proxyFailClosed(): boolean {
  return process.env.AMAZON_COLLECT_PROXY_FAIL_CLOSED?.trim().toLowerCase() === "true";
}

export function detailWaitUntil(): "domcontentloaded" | "commit" | "load" {
  const raw = (process.env.AMAZON_COLLECT_DETAIL_WAIT_UNTIL ?? "").trim().toLowerCase();
  if (raw === "commit" || raw === "load") return raw;
  return "domcontentloaded";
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
  // Keyword detail reads are reusable for the same day, organization, marketplace,
  // ZIP code, language and product URL. Set to 0 to disable. The fallback matches
  // the value shipped in `.env.example` so source runs, the desktop bundle and
  // template-based deployments cache the same number of detail pages.
  return intEnv("AMAZON_COLLECT_DETAIL_CACHE_ITEMS", 5000, 0, 50000);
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

/**
 * The delivery-location editor only accepts a postal code in the site's own
 * format — a US ZIP never resolves on amazon.ca / .co.uk / .de / ... . Each
 * supported site therefore carries a well-known postal code (and city, used to
 * prove the location actually changed).
 */
const POSTAL_CODE_BY_HOST: Record<string, string> = {
  "www.amazon.com": "97201",
  "www.amazon.ca": "M5V 2T6",
  "www.amazon.co.uk": "SW1A 1AA",
  "www.amazon.de": "10115",
  "www.amazon.fr": "75001",
  "www.amazon.it": "00144",
  "www.amazon.es": "28001",
  "www.amazon.co.jp": "100-0001",
  "www.amazon.com.au": "2000"
};

const POSTAL_CITY_BY_HOST: Record<string, string> = {
  "www.amazon.com": "Portland",
  "www.amazon.ca": "Toronto",
  "www.amazon.co.uk": "London",
  "www.amazon.de": "Berlin",
  "www.amazon.fr": "Paris",
  "www.amazon.it": "Roma",
  "www.amazon.es": "Madrid",
  "www.amazon.co.jp": "Tokyo",
  "www.amazon.com.au": "Sydney"
};

/** Per-site env override; `AMAZON_ZIP_CODE` stays the US (amazon.com) slot. */
const POSTAL_CODE_ENV_BY_HOST: Record<string, string> = {
  "www.amazon.com": "AMAZON_ZIP_CODE",
  "www.amazon.ca": "AMAZON_ZIP_CODE_CA",
  "www.amazon.co.uk": "AMAZON_ZIP_CODE_UK",
  "www.amazon.de": "AMAZON_ZIP_CODE_DE",
  "www.amazon.fr": "AMAZON_ZIP_CODE_FR",
  "www.amazon.it": "AMAZON_ZIP_CODE_IT",
  "www.amazon.es": "AMAZON_ZIP_CODE_ES",
  "www.amazon.co.jp": "AMAZON_ZIP_CODE_JP",
  "www.amazon.com.au": "AMAZON_ZIP_CODE_AU"
};

function postalHost(marketplace?: string | null): string {
  try {
    return normalizeMarketplaceHost(marketplace ?? "amazon.com");
  } catch {
    return "www.amazon.com";
  }
}

/**
 * Postal code to apply for a marketplace. Precedence: the monitor's own field →
 * the site's env override → the built-in well-known code for that site.
 */
export function defaultZipCode(zipCode?: string | null, marketplace?: string | null): string {
  const explicit = zipCode?.trim();
  if (explicit) return explicit;
  const host = postalHost(marketplace);
  const envName = POSTAL_CODE_ENV_BY_HOST[host];
  const envValue = envName ? process.env[envName]?.trim() : undefined;
  if (envValue) return envValue;
  return POSTAL_CODE_BY_HOST[host] ?? POSTAL_CODE_BY_HOST["www.amazon.com"];
}

/**
 * Text that proves the requested postal code was applied. Amazon shows either the
 * postal code or the city in the location label, and the written form of a postal
 * code may differ in spacing (`M5V2T6` vs `M5V 2T6`).
 */
export function expectedDeliveryLocation(postalCode: string, marketplace?: string | null): RegExp {
  const host = postalHost(marketplace);
  const builtInPostal = POSTAL_CODE_BY_HOST[host];
  const city =
    builtInPostal && normalizePostalToken(postalCode) === normalizePostalToken(builtInPostal)
      ? POSTAL_CITY_BY_HOST[host]
      : undefined;
  const postalPattern = `(?<![A-Za-z0-9])${escapeRegExp(postalCode.trim()).replace(/\s+/g, "\\s*")}(?![A-Za-z0-9])`;
  const alternatives = [postalPattern];
  if (city) alternatives.push(`(?<![A-Za-z0-9])${escapeRegExp(city)}(?![A-Za-z0-9])`);
  return new RegExp(`(?:${alternatives.join("|")})`, "i");
}

function normalizePostalToken(value: string): string {
  return value.trim().replace(/\s+/g, "").toUpperCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ── Review VOC collection knobs ──────────────────────────────────────────────
// 评论页比搜索页更敏感：这里集中管理 review 采集的节奏与风控参数。

/**
 * How many competitors one competitor-VOC run may visit. Review pages are the
 * most block-sensitive surface Amazon has, so the cap stays conservative.
 */
export function competitorVocMaxTargets(): number {
  return intEnv("AMAZON_COMPETITOR_VOC_MAX_TARGETS", 5, 1, 50);
}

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
/** How many `filterByStar=critical` pages to request when recent reviews lack negatives. */
/** Extra "most helpful" page requested when the recent list is sparse. */
export function reviewTopPassPages(): number {
  return intEnv("AMAZON_REVIEW_TOP_PASS_PAGES", 1, 0, 5);
}

/** Collected-review count below which the helpful-sorted top pass runs. */
export function reviewTopPassSampleThreshold(): number {
  return intEnv("AMAZON_REVIEW_TOP_PASS_THRESHOLD", 8, 0, 100);
}

/**
 * Retention sweep: execution logs/screenshots older than these windows are
 * deleted periodically by the worker (0 hours disables the sweep).
 */
/**
 * Price/quality opportunity gate: minimum average rating (0-5) and minimum
 * Top100 listings for a brand to count as an opportunity.
 */
export function opportunityRatingFloor(): number {
  const value = process.env.AMAZON_OPPORTUNITY_RATING_FLOOR?.trim();
  if (!value) return 4.4;
  const raw = Number(value);
  return Number.isFinite(raw) && raw >= 0 && raw <= 5 ? raw : 4.4;
}

export function opportunityMinProducts(): number {
  return intEnv("AMAZON_OPPORTUNITY_MIN_PRODUCTS", 3, 1, 100);
}

/** Five-star supplement pages per target when recent reviews skew negative (0 disables). */
export function reviewTopStarPages(): number {
  return intEnv("AMAZON_REVIEW_TOP_STAR_PAGES", 0, 0, 3);
}

/** Positive (4-5 star) share below which the five-star supplement runs, in percent. */
export function reviewTopStarPositiveShareThreshold(): number {
  return intEnv("AMAZON_REVIEW_TOP_STAR_POSITIVE_SHARE", 60, 1, 100);
}

/** Days of SERP snapshots to keep (0 keeps everything). */
export function retentionSnapshotDays(): number {
  const days = intEnv("AMAZON_RETENTION_SNAPSHOT_DAYS", 0, 0, 3650);
  return days > 0 && days < 7 ? 7 : days;
}

/** Days of category BSR snapshots to keep (0 keeps everything). */
export function retentionCategorySnapshotDays(): number {
  const days = intEnv("AMAZON_RETENTION_CATEGORY_SNAPSHOT_DAYS", 0, 0, 3650);
  return days > 0 && days < 7 ? 7 : days;
}

/** Queue age that raises the "queue stuck" operational alert. */
export function queueStuckMinutes(): number {
  return intEnv("AMAZON_QUEUE_STUCK_MINUTES", 60, 1, 1440);
}

export function retentionLogDays(): number {
  return intEnv("AMAZON_RETENTION_LOG_DAYS", 180, 1, 3650);
}

export function retentionScreenshotDays(): number {
  return intEnv("AMAZON_RETENTION_SCREENSHOT_DAYS", 30, 1, 3650);
}

export function retentionIntervalHours(): number {
  return intEnv("AMAZON_RETENTION_INTERVAL_HOURS", 24, 0, 720);
}

/** CR3 rise (percentage points day over day) that raises a brand-concentration signal. */
export function brandConcentrationThresholdPoints(): number {
  return intEnv("AMAZON_BRAND_CONCENTRATION_THRESHOLD_POINTS", 10, 1, 50);
}

/** Ads-share rise (percentage points vs the 7-day average) that raises a pressure event. */
export function adsPressureThresholdPoints(): number {
  return intEnv("AMAZON_ADS_PRESSURE_THRESHOLD_POINTS", 15, 1, 50);
}

export function reviewCriticalPages(): number {
  return intEnv("AMAZON_REVIEW_CRITICAL_PAGES", 1, 0, 5);
}

/** Recent-review negatives below this count trigger the critical pass (0 disables it). */
export function reviewCriticalNegativeThreshold(): number {
  return intEnv("AMAZON_REVIEW_CRITICAL_NEGATIVE_THRESHOLD", 3, 0, 50);
}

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

// ── Search / Category / Detail pacing & pipeline breaker knobs ────────────────

/** Fractional jitter (± this ratio) applied to search/category retry delays. */
export function retryJitterRatio(): number {
  const raw = Number(process.env.AMAZON_COLLECT_RETRY_JITTER_RATIO);
  return Number.isFinite(raw) ? Math.min(1, Math.max(0, raw)) : 0.2;
}

/** Process-wide minimum spacing between search SERP page navigations. */
export function searchMinRequestIntervalMs(): number {
  return intEnv("AMAZON_SEARCH_MIN_REQUEST_INTERVAL_MS", 3000, 0, 600_000);
}

/** Random jitter added on top of search minimum spacing. */
export function searchJitterMs(): number {
  return intEnv("AMAZON_SEARCH_JITTER_MS", 1500, 0, 60_000);
}

/** Base adaptive penalty pushed onto search pacer slots after a block/throttle. */
export function searchBlockPenaltyMs(): number {
  return intEnv("AMAZON_SEARCH_BLOCK_PENALTY_MS", 30_000, 0, 600_000);
}

/** Process-wide minimum spacing between Best Sellers category page navigations. */
export function categoryMinRequestIntervalMs(): number {
  return intEnv("AMAZON_CATEGORY_MIN_REQUEST_INTERVAL_MS", 4000, 0, 600_000);
}

/** Random jitter added on top of category minimum spacing. */
export function categoryJitterMs(): number {
  return intEnv("AMAZON_CATEGORY_JITTER_MS", 2000, 0, 60_000);
}

/** Base adaptive penalty pushed onto category pacer slots after a block/throttle. */
export function categoryBlockPenaltyMs(): number {
  return intEnv("AMAZON_CATEGORY_BLOCK_PENALTY_MS", 30_000, 0, 600_000);
}

/** Process-wide minimum spacing between product detail page navigations. */
export function detailMinRequestIntervalMs(): number {
  return intEnv("AMAZON_DETAIL_MIN_REQUEST_INTERVAL_MS", 500, 0, 600_000);
}

/** Random jitter added on top of detail minimum spacing. */
export function detailJitterMs(): number {
  return intEnv("AMAZON_DETAIL_JITTER_MS", 500, 0, 60_000);
}

/** Base adaptive penalty pushed onto detail pacer slots after a block/throttle. */
export function detailBlockPenaltyMs(): number {
  return intEnv("AMAZON_DETAIL_BLOCK_PENALTY_MS", 20_000, 0, 600_000);
}

/** Cooldown suggested for blocked keyword/category retries. */
export function collectBlockCooldownMs(): number {
  return intEnv("AMAZON_COLLECT_BLOCKED_COOLDOWN_MS", 10 * 60_000, 0, 24 * 60 * 60_000);
}

/** Consecutive blocked jobs per (taskType, marketplace) before the circuit breaker trips. */
export function collectBreakerThreshold(): number {
  return intEnv("AMAZON_COLLECT_BREAKER_THRESHOLD", 3, 1, 100);
}

/** How long an open collection circuit breaker pauses that (taskType, marketplace). */
export function collectBreakerPauseMs(): number {
  return intEnv("AMAZON_COLLECT_BREAKER_PAUSE_MS", 15 * 60_000, 0, 24 * 60 * 60_000);
}
