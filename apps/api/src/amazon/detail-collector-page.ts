import type { BrowserContext, Page } from "playwright";
import { setDeliveryZipCode, waitForNetworkIdleIfEnabled } from "./browser.js";
import { detailSettleMs, detailTimeoutMs, detailWaitUntil } from "./config.js";
import { deliveryZipTarget, hasVerifiedDeliveryZip, isDeliveryZipInCooldown, markDeliveryZipVerified } from "./context.js";
import { boundedTimeoutMs } from "./deadline.js";
import { hasWeakBrandValue } from "./brand-quality.js";
import { assertMarketplaceFidelity, isMarketplaceRedirectError } from "./marketplace-fidelity.js";
import { AmazonSignInWallError, assertDetailPageNotBlocked, assertResponseNotThrottled } from "./page-guards.js";
import { extractProductDetailRanks, type RequiredDetailMetrics } from "./parsers/product-detail-parser.js";
import { extractStorePageBrand } from "./parsers/store-brand-parser.js";
import { isAmazonBlockError, isAmazonThrottleError } from "./retry.js";

export type DetailPayload = ReturnType<typeof extractProductDetailRanks>;

const deliveryZipRecoveries = new WeakMap<BrowserContext, DeliveryZipRecovery>();

/**
 * Store-page brand lookups are expensive (a full navigation away from the
 * product page) and highly repetitive: a 100-product Best Sellers page is
 * routinely dominated by a dozen storefronts. Cache per browser context so the
 * second product from a store costs nothing.
 */
const storeBrandCache = new WeakMap<BrowserContext, Map<string, Promise<string | null>>>();
/** Upper bound on cached storefronts per context; a run rarely spans more. */
const STORE_BRAND_CACHE_MAX_ITEMS = 400;

function storeBrandCacheFor(context: BrowserContext): Map<string, Promise<string | null>> {
  let cache = storeBrandCache.get(context);
  if (!cache) {
    cache = new Map();
    storeBrandCache.set(context, cache);
  }
  return cache;
}

export async function readDetailWithRetry(page: Page): Promise<DetailPayload> {
  const detail = await page.evaluate(extractProductDetailRanks);
  if (detail.rating !== null && detail.reviewCount !== null) {
    return detail;
  }

  return mergeDetailPayload(detail, await readLateMetrics(page, detail));
}

export interface DetailPageNavigationOptions {
  deadlineAt?: number;
  marketplace?: string;
  label?: string;
}

export async function openDetailPage(
  page: Page,
  productUrl: string,
  options: DetailPageNavigationOptions = {}
): Promise<void> {
  const waitUntil = detailWaitUntil();
  const navTimeout = boundedTimeoutMs(options.deadlineAt, detailTimeoutMs());
  const response = await page.goto(productUrl, { waitUntil, timeout: navTimeout });
  await assertResponseNotThrottled(response ?? null, options.label ?? productUrl, "Detail");
  if (options.marketplace && typeof page.url === "function") {
    await assertMarketplaceFidelity(page, options.marketplace, options.label ?? `detail page ${productUrl}`);
  }
  if (waitUntil === "commit") {
    // `commit` resolves before the document is parsed; wait for the product shell
    // and below-the-fold metric containers so the parser never reads a half-built DOM.
    await page.waitForSelector("#productTitle, #dp", { timeout: boundedTimeoutMs(options.deadlineAt, detailTimeoutMs()) }).catch(() => undefined);
    await page
      .waitForSelector(
        "#averageCustomerReviews, #detailBullets_feature_div, #prodDetails, #SalesRank, #corePriceDisplay_desktop_feature_div",
        { timeout: Math.min(2500, boundedTimeoutMs(options.deadlineAt, detailTimeoutMs())) }
      )
      .catch(() => undefined);
  }
  await waitForNetworkIdleIfEnabled(page, boundedTimeoutMs(options.deadlineAt, detailTimeoutMs()));
  await page.waitForTimeout(detailSettleMs()).catch(() => undefined);
}

export async function recoverMissingCriticalMetrics(
  page: Page,
  detail: DetailPayload,
  options: {
    marketplace: string;
    zipCode?: string | null;
    productUrl: string;
    deadlineAt?: number;
    assertPageReady(): Promise<void>;
  }
): Promise<DetailPayload> {
  if (!hasMissingCriticalMetrics(detail)) {
    return detail;
  }

  // Only a delivery-location change makes the already-loaded document stale. When
  // the ZIP was verified earlier for this context, re-navigating the same product
  // URL bought nothing but a second full page load per product.
  const zipState = await reapplyDeliveryZipForContext(page, options.marketplace, options.zipCode);
  if (zipState === "unchanged") {
    // The document has not changed since the first read, and that read already
    // polled for late metrics. Re-reading the same DOM cannot add data, so skip it
    // instead of paying another settle + poll cycle per unrated product.
    return detail;
  }
  await openDetailPage(page, options.productUrl, {
    deadlineAt: options.deadlineAt,
    marketplace: options.marketplace,
    label: `detail recovery ${options.productUrl}`
  });
  await options.assertPageReady();
  return mergeDetailPayload(detail, await readDetailWithRetry(page));
}

/**
 * One delivery-location attempt per context is the point where the page is
 * navigated away; after that the caller must re-open the product page.
 *
 * `unchanged` means the document is still the one already read. A failed attempt
 * is retried on the next product a bounded number of times — retrying the whole
 * ZIP flow for every unrated product made a throttled context crawl.
 */
const DELIVERY_ZIP_RECOVERY_ATTEMPTS = 2;

interface DeliveryZipRecovery {
  target: string;
  attempts: number;
  lastSucceeded: boolean | null;
  attempt: Promise<void> | null;
}

async function reapplyDeliveryZipForContext(
  page: Page,
  marketplace: string,
  zipCode?: string | null
): Promise<"reloaded" | "unchanged"> {
  // A collection context shares the delivery cookies across all its product pages.
  const context = page.context();
  const target = deliveryZipTarget(marketplace, zipCode);
  const previous = deliveryZipRecoveries.get(context);
  if (!previous && hasVerifiedDeliveryZip(context, target)) return "unchanged";
  if (previous?.target === target) {
    // A concurrent product already started the flow: its page is the one being
    // navigated, and our document predates the ZIP, so it must be re-opened if it succeeded.
    if (previous.attempt) {
      await previous.attempt.catch(() => undefined);
      return previous.lastSucceeded ? "reloaded" : "unchanged";
    }
    if (previous.lastSucceeded) {
      return "unchanged";
    }
    if (previous.attempts >= DELIVERY_ZIP_RECOVERY_ATTEMPTS) {
      return "unchanged";
    }
  }
  if (isDeliveryZipInCooldown(marketplace, zipCode, context)) {
    return "unchanged";
  }

  const recovery: DeliveryZipRecovery = {
    target,
    attempts: (previous?.target === target ? previous.attempts : 0) + 1,
    lastSucceeded: null,
    attempt: null
  };
  deliveryZipRecoveries.set(context, recovery);
  recovery.attempt = setDeliveryZipCode(page, marketplace, zipCode).then(
    () => {
      recovery.lastSucceeded = true;
      markDeliveryZipVerified(context, target);
    },
    () => {
      recovery.lastSucceeded = false;
    }
  );
  await recovery.attempt;
  recovery.attempt = null;
  return recovery.lastSucceeded ? "reloaded" : "unchanged";
}

export function preferCurrentPrice(existing: number | null | undefined, detailCurrent: number | null): number | null {
  return existing ?? detailCurrent ?? null;
}

export function resolveOriginalPrice(existing: number | null | undefined, detailOriginal: number | null, current: number | null): number | null {
  const candidates = [existing ?? null, detailOriginal ?? null].filter((value): value is number => value !== null);
  const validCandidates = candidates.filter((value) => current === null || value > current);
  if (validCandidates.length === 0) {
    return null;
  }
  return Math.max(...validCandidates);
}

export async function resolveBrandFromStorePage(
  page: Page,
  storeUrl: string | null,
  currentBrand: string | null,
  title: string,
  options: DetailPageNavigationOptions = {}
): Promise<string | null> {
  const resolvedStoreUrl = storeUrl;
  if (!resolvedStoreUrl || !shouldVerifyBrandThroughStore(resolvedStoreUrl, currentBrand, title)) {
    return currentBrand;
  }

  // Store the pending visit so concurrent detail workers can share it too.
  const cache = storeBrandCacheFor(page.context());
  let lookup = cache.get(resolvedStoreUrl);
  if (!lookup) {
    lookup = readStorePageBrand(page, resolvedStoreUrl, title, options);
    if (cache.size < STORE_BRAND_CACHE_MAX_ITEMS) cache.set(resolvedStoreUrl, lookup);
  }

  try {
    return (await lookup) ?? currentBrand;
  } catch (error) {
    if (cache.get(resolvedStoreUrl) === lookup) cache.delete(resolvedStoreUrl);
    if (
      isAmazonBlockError(error) ||
      isAmazonThrottleError(error) ||
      isMarketplaceRedirectError(error) ||
      error instanceof AmazonSignInWallError
    ) {
      throw error;
    }
    return currentBrand;
  }
}

function safeHostFromUrl(url: string): string | undefined {
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

async function readStorePageBrand(
  page: Page,
  url: string,
  title: string,
  options: DetailPageNavigationOptions = {}
): Promise<string | null> {
  const navTimeout = boundedTimeoutMs(options.deadlineAt, detailTimeoutMs());
  const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: navTimeout });
  await assertResponseNotThrottled(response ?? null, `storefront ${url}`, "Detail");
  const targetMarketplace = options.marketplace ?? safeHostFromUrl(url);
  if (targetMarketplace && typeof page.url === "function") {
    await assertMarketplaceFidelity(page, targetMarketplace, `storefront ${url}`);
  }
  await assertDetailPageNotBlocked(page, `storefront ${url}`, response ?? null);
  await waitForNetworkIdleIfEnabled(page, boundedTimeoutMs(options.deadlineAt, detailTimeoutMs()));
  await page.waitForTimeout(detailSettleMs()).catch(() => undefined);
  const brand = await page.evaluate(extractStorePageBrand);
  return hasWeakBrandValue(brand, title) ? null : brand;
}

async function readLateMetrics(page: Page, initial: DetailPayload): Promise<DetailPayload> {
  // Products that were never rated have no review block at all. Waiting for one
  // to become visible (2s) and then polling for it (1.2s) burns those seconds on
  // every unrated product, which is exactly the long-tail/new-listing case where
  // a collection job visits many detail pages.
  if (!(await hasReviewBlock(page))) {
    return initial;
  }

  const reviewSection = page
    .locator(
      "#acrCustomerReviewText, #acrCustomerReviewLink span, [data-hook='total-review-count'], #averageCustomerReviews .a-icon-alt, [data-hook='rating-out-of-text']"
    )
    .first();
  // The parser can read hidden text and attributes. Poll immediately and keep
  // the old combined 2s visibility + 1.2s metrics budget if the section is hidden.
  const timeout = await reviewSection.isVisible().catch(() => false) ? 1200 : 3200;

  const readWhenReady: (required: RequiredDetailMetrics) => DetailPayload | null = extractProductDetailRanks;
  const required = { rating: initial.rating === null, reviewCount: initial.reviewCount === null };
  const ready = await page.waitForFunction(readWhenReady, required, { polling: 100, timeout }).catch(() => null);
  if (ready) {
    try {
      const detail = await ready.jsonValue().catch(() => null);
      if (detail) return detail;
    } finally {
      await ready.dispose().catch(() => undefined);
    }
  }
  return page.evaluate(extractProductDetailRanks);
}

const REVIEW_BLOCK_SELECTOR = [
  "#acrCustomerReviewText",
  "#acrCustomerReviewLink",
  "#averageCustomerReviews",
  "#acrPopover",
  "[data-hook='total-review-count']",
  "[data-hook='rating-out-of-text']",
  "[data-hook='average-star-rating']"
].join(", ");

/**
 * Whether the document carries any review/rating DOM at all.
 *
 * Locator-based (not `page.evaluate`) so the probe does not consume the scripted
 * payload sequences that collector tests use. Any failure — including a mock page
 * without `count()` — falls back to the historical "assume present" path.
 */
async function hasReviewBlock(page: Page): Promise<boolean> {
  try {
    return (await page.locator(REVIEW_BLOCK_SELECTOR).count()) > 0;
  } catch {
    return true;
  }
}

function hasMissingCriticalMetrics(detail: DetailPayload): boolean {
  return detail.rating === null || detail.reviewCount === null;
}

function mergeDetailPayload(detail: DetailPayload, retried: DetailPayload): DetailPayload {
  return {
    ...detail,
    title: retried.title ?? detail.title,
    brand: retried.brand ?? detail.brand,
    storeUrl: retried.storeUrl ?? detail.storeUrl,
    couponText: retried.couponText,
    dealBadge: retried.dealBadge,
    currentPrice: retried.currentPrice ?? detail.currentPrice,
    originalPrice: retried.originalPrice ?? detail.originalPrice,
    currency: retried.currency ?? detail.currency,
    rating: retried.rating ?? detail.rating,
    reviewCount: retried.reviewCount ?? detail.reviewCount,
    iceType: retried.iceType ?? detail.iceType,
    bsrRank: retried.bsrRank ?? detail.bsrRank,
    bsrCategory: retried.bsrCategory ?? detail.bsrCategory,
    bsrText: retried.bsrText ?? detail.bsrText,
    bestsellerRanks: retried.bestsellerRanks.length > 0 ? retried.bestsellerRanks : detail.bestsellerRanks,
    cardBadge: retried.cardBadge ?? detail.cardBadge,
    boughtInPastMonth: retried.boughtInPastMonth ?? detail.boughtInPastMonth,
    sellerText: retried.sellerText ?? detail.sellerText,
    availabilityText: retried.availabilityText ?? detail.availabilityText,
    ratingDistribution: retried.ratingDistribution ?? detail.ratingDistribution
  };
}

function shouldVerifyBrandThroughStore(storeUrl: string | null | undefined, brand: string | null | undefined, title: string): boolean {
  return Boolean(storeUrl) && hasWeakBrandValue(brand, title);
}
