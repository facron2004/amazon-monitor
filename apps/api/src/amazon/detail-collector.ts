import type { BrowserContext, Page } from "playwright";
import type { BestSellerProductInput, CategoryMonitor, KeywordMonitor, SerpProductInput } from "@amazon-monitor/shared";
import { abortableDelay, abortableWait, type AbortableCollectOptions, throwIfAborted } from "./abort.js";
import { bestSellerDetailTopN, detailCacheMaxItems, maxDetailProducts, retryJitterRatio } from "./config.js";
import { deliveryZipTarget, hasVerifiedDeliveryZip } from "./context.js";
import { DETAIL_PAGE_BUDGET_MS, hasCollectionBudget } from "./deadline.js";
import { recordDetailCacheHit, recordDetailCacheMiss } from "./detail-cache-stats.js";
import { DetailFailureBreaker, type DetailFailureKind } from "./detail-failure-breaker.js";
import { runDetailPageWorkers } from "./detail-page-workers.js";
import { isMarketplaceRedirectError } from "./marketplace-fidelity.js";
import { assertCategoryNotBlocked, assertNotBlocked } from "./page-guards.js";
import { ProxyPoolExhaustedError } from "./proxy-pool.js";
import { sharedDetailRequestPacer } from "./request-pacer.js";
import {
  classifyCollectionError,
  computeRetryDelayMs,
  isAmazonBlockError,
  isAmazonThrottleError,
  isRetryableAmazonNetworkError,
  isRobotCheckGatePassed
} from "./retry.js";
import {
  applyCachedBestSellerDetails,
  applySearchDetailRanks,
  detailCacheKey,
  needsDetailStoreBrand,
  rememberBestSellerDetail,
  pickBestSellerDetail,
  prioritizeDetailCollection,
  rememberDetailRanks,
  searchDetailCacheKey,
  shouldCollectBestSellerDetails,
  type BestSellerDetailCacheValue,
  type DetailRankCacheValue
} from "./detail-collector-cache.js";
import {
  openDetailPage,
  preferCurrentPrice,
  readDetailWithRetry,
  recoverMissingCriticalMetrics,
  resolveBrandFromStorePage,
  resolveOriginalPrice
} from "./detail-collector-page.js";

export type { BestSellerDetailCacheValue, DetailRankCacheValue } from "./detail-collector-cache.js";

/**
 * Detail-page collection options. `detailBreaker` is shared across the pages of
 * one job so a throttled run stops probing instead of burning the whole budget.
 */
export interface DetailCollectOptions extends AbortableCollectOptions {
  detailBreaker?: DetailFailureBreaker;
  /**
   * Whether this browser context applied the configured delivery ZIP. Detail
   * reads are cached per scope so a job that fell back to Amazon's own location
   * never reuses (or poisons) values read under the requested ZIP.
   */
  detailCacheScope?: "verified" | "unverified";
  /**
   * Extra cache-key variant for the category cache: the delivery ZIP actually
   * applied to this context, so values read under different locations never mix.
   */
  detailCacheVariant?: string;
  /** Optional tenant scope for the Best Sellers detail cache. */
  detailCacheOrgId?: number;
}

type PendingDetails = Map<string, Promise<DetailRankCacheValue>>;
const pendingSearchDetails = new WeakMap<Map<string, DetailRankCacheValue>, PendingDetails>();
const pendingBestSellerDetails = new WeakMap<Map<string, BestSellerDetailCacheValue>, PendingDetails>();

const DETAIL_TRANSIENT_MAX_ATTEMPTS = 2;
const DETAIL_TRANSIENT_RETRY_BASE_MS = 1000;

function resolveBestSellerCacheKey(
  date: string,
  marketplace: string,
  asin: string,
  options: DetailCollectOptions
): string {
  if (options.detailCacheOrgId !== undefined || options.detailCacheScope !== undefined) {
    return detailCacheKey(date, marketplace, asin, {
      orgId: options.detailCacheOrgId,
      deliveryScope: options.detailCacheScope,
      deliveryVariant: options.detailCacheVariant
    });
  }
  return detailCacheKey(date, marketplace, asin, options.detailCacheVariant);
}

function hasCompleteCachedBestSellerDetail(cached: BestSellerDetailCacheValue | undefined): boolean {
  return Boolean(cached && cached.rating !== null && cached.reviewCount !== null);
}

function isFatalDetailError(error: unknown): boolean {
  return (
    isAmazonBlockError(error) ||
    isAmazonThrottleError(error) ||
    error instanceof ProxyPoolExhaustedError ||
    (error instanceof Error && error.name === "ProxyPoolExhaustedError") ||
    isMarketplaceRedirectError(error)
  );
}

function isBoundedRetryableDetailError(error: unknown): boolean {
  const classified = classifyCollectionError(error);
  if (classified.category === "network") {
    return true;
  }
  if (classified.category === "throttled" && classified.httpStatus === 503) {
    return true;
  }
  return isRobotCheckGatePassed(classified.message) || isRetryableAmazonNetworkError(classified.message);
}

function breakerKindForCategory(category: ReturnType<typeof classifyCollectionError>["category"]): DetailFailureKind {
  if (category === "blocked") return "blocked";
  if (category === "throttled") return "throttled";
  if (category === "not_found") return "not_found";
  return "transient";
}

function shouldRecordDetailRetryFailure(category: ReturnType<typeof classifyCollectionError>["category"]): boolean {
  return category !== "blocked" && category !== "throttled" && category !== "timeout" && category !== "network" && category !== "proxy_exhausted" && category !== "redirect";
}

async function readDetailWithBoundedRetry(
  url: string,
  readPage: <Result>(targetUrl: string, read: (page: Page) => Promise<Result>) => Promise<Result>,
  read: (page: Page) => Promise<DetailRankCacheValue>,
  options: DetailCollectOptions
): Promise<DetailRankCacheValue> {
  for (let attempt = 1; attempt <= DETAIL_TRANSIENT_MAX_ATTEMPTS; attempt += 1) {
    try {
      throwIfAborted(options.signal);
      return await readPage(url, read);
    } catch (error) {
      throwIfAborted(options.signal);
      if (attempt >= DETAIL_TRANSIENT_MAX_ATTEMPTS || !isBoundedRetryableDetailError(error)) {
        throw error;
      }
      if (!hasCollectionBudget(options.deadlineAt, DETAIL_PAGE_BUDGET_MS)) {
        throw error;
      }
      const classified = classifyCollectionError(error);
      if (classified.category === "throttled") {
        sharedDetailRequestPacer().noteBlock(classified.retryAfterMs);
      }
      if (!isRobotCheckGatePassed(classified.message)) {
        const delayMs = computeRetryDelayMs({
          baseDelayMs: DETAIL_TRANSIENT_RETRY_BASE_MS,
          attempt,
          jitterRatio: retryJitterRatio(),
          retryAfterMs: classified.retryAfterMs
        });
        await abortableDelay(delayMs, options.signal);
      }
    }
  }
  throw new Error(`Detail read exhausted retries for ${url}`);
}

export async function collectMissingBestSellerDetails(
  context: BrowserContext,
  category: CategoryMonitor,
  products: BestSellerProductInput[],
  pageNo: number,
  date: string,
  detailCache: Map<string, BestSellerDetailCacheValue>,
  options: DetailCollectOptions = {}
): Promise<BestSellerProductInput[]> {
  throwIfAborted(options.signal);
  const forceRefresh = options.forceRefresh === true;
  const detailBreaker = options.detailBreaker ?? new DetailFailureBreaker();
  const cacheKeyFor = (product: BestSellerProductInput) =>
    resolveBestSellerCacheKey(date, category.marketplace, product.asin, options);
  const withCachedDetails = forceRefresh
    ? products
    : products.map((product) => applyCachedBestSellerDetails(product, detailCache.get(cacheKeyFor(product))));
  // Cap how many detail pages we open per best-seller task. `crawlTopN=100`
  // used to launch 100 detail pages serially through `detailConcurrency=3`,
  // which dominated total runtime for large categories. We still visit the
  // top N (env-tunable) — products past the cap keep whatever data the
  // best-seller card already exposed (rank/title/price).
  const detailCap = Math.max(0, Math.min(bestSellerDetailTopN(), maxDetailProducts()));
  if (!forceRefresh) {
    const cacheHits = products.filter((product) => hasCompleteCachedBestSellerDetail(detailCache.get(cacheKeyFor(product)))).length;
    for (let index = 0; index < cacheHits; index += 1) {
      recordDetailCacheHit("category");
    }
  }
  const candidates = withCachedDetails.filter(
    (product) =>
      shouldCollectBestSellerDetails(product) &&
      (forceRefresh || !hasCompleteCachedBestSellerDetail(detailCache.get(cacheKeyFor(product))))
  );
  const missing = prioritizeDetailCollection(candidates).slice(0, detailCap);
  if (missing.length === 0) {
    return withCachedDetails;
  }

  const enriched = await collectBestSellerDetailBatch(
    context, category, missing.map((product) => ({ product, pageNo })), date, { ...options, detailBreaker }, detailCache
  );
  const enrichedByAsin = new Map(enriched.map((product) => [product.asin, product]));
  return withCachedDetails.map((product) => enrichedByAsin.get(product.asin) ?? product);
}

export function collectBestSellerDetailBatch(
  context: BrowserContext,
  category: CategoryMonitor,
  items: Array<{ product: BestSellerProductInput; pageNo: number }>,
  date: string,
  options: DetailCollectOptions,
  detailCache?: Map<string, BestSellerDetailCacheValue>
): Promise<BestSellerProductInput[]> {
  const detailBreaker = options.detailBreaker ?? new DetailFailureBreaker();
  const deliveryTarget = deliveryZipTarget(category.marketplace);
  let inFlight: PendingDetails | undefined;
  if (detailCache && !options.forceRefresh && detailCacheMaxItems() > 0 && hasVerifiedDeliveryZip(context, deliveryTarget)) {
    inFlight = pendingBestSellerDetails.get(detailCache);
    if (!inFlight) {
      inFlight = new Map();
      pendingBestSellerDetails.set(detailCache, inFlight);
    }
  }
  return runDetailPageWorkers(context, items, options.signal, async ({ product, pageNo }, readPage) => {
    if (detailBreaker.isTripped) {
      // Amazon is throttling detail pages; keep the list-page data and stop probing.
      return product;
    }
    const retrySkip = options.detailRetry?.shouldSkip(product.asin, category.marketplace);
    if (retrySkip) {
      console.log(`[Collector] Detail page skipped for ASIN ${product.asin}: ${retrySkip}`);
      return product;
    }
    try {
      throwIfAborted(options.signal);
      if (!hasCollectionBudget(options.deadlineAt, DETAIL_PAGE_BUDGET_MS)) {
        return product;
      }
      const key = inFlight ? JSON.stringify([category.orgId, date, deliveryTarget, options.detailCacheVariant, product.asin, product.productUrl]) : "";
      const pending = inFlight?.get(key);
      if (pending) {
        const shared = await abortableWait(pending, detailWaitSignal(options)).catch(() => undefined);
        throwIfAborted(options.signal);
        if (shared && (shared.storeBrand || !needsDetailStoreBrand(product, shared))) {
          recordDetailCacheHit("category");
          return applyBestSellerDetail(product, shared);
        }
        if (detailBreaker.isTripped || !hasCollectionBudget(options.deadlineAt, DETAIL_PAGE_BUDGET_MS)) return product;
      }

      const request = readDetailWithBoundedRetry(
        product.productUrl,
        readPage,
        (page) => readBestSellerDetail(page, category, product, pageNo, date, options),
        options
      );
      inFlight?.set(key, request);
      const detail = await request.finally(() => {
        if (inFlight?.get(key) === request) inFlight.delete(key);
      });
      const enrichedProduct = applyBestSellerDetail(product, detail);
      sharedDetailRequestPacer().recordSuccess();
      detailBreaker.recordSuccess();
      options.detailRetry?.recordSuccess(product.asin, category.marketplace);
      recordDetailCacheMiss("category");
      if (detailCache) {
        rememberBestSellerDetail(
          detailCache,
          resolveBestSellerCacheKey(date, category.marketplace, product.asin, options),
          pickBestSellerDetail(enrichedProduct)
        );
      }
      return enrichedProduct;
    } catch (error) {
      throwIfAborted(options.signal);
      const classified = classifyCollectionError(error);
      if (classified.category === "blocked" || classified.category === "throttled") {
        sharedDetailRequestPacer().noteBlock(classified.retryAfterMs);
      }
      if (shouldRecordDetailRetryFailure(classified.category)) {
        options.detailRetry?.recordFailure(product.asin, category.marketplace, firstErrorLine(error));
      }
      if (detailBreaker.recordFailure(breakerKindForCategory(classified.category))) {
        console.warn(
          `[Collector] Detail collection stopped for category "${category.name}" after ${detailBreaker.threshold} ` +
            `consecutive failures; keeping the ${items.length} list rows already collected. Last error: ${firstErrorLine(error)}`
        );
      }
      if (isFatalDetailError(error)) {
        throw error;
      }
      return product;
    }
  });
}

function detailWaitSignal({ signal, deadlineAt }: DetailCollectOptions): AbortSignal | undefined {
  if (deadlineAt === undefined) return signal;
  const remaining = Math.max(0, Math.min(Math.ceil(deadlineAt - Date.now()), 2_147_483_647));
  const deadline = AbortSignal.timeout(remaining);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

async function readBestSellerDetail(
  page: Page,
  category: CategoryMonitor,
  product: BestSellerProductInput,
  pageNo: number,
  date: string,
  options: AbortableCollectOptions = {}
): Promise<DetailRankCacheValue> {
  throwIfAborted(options.signal);
  await openDetailPage(page, product.productUrl, {
    deadlineAt: options.deadlineAt,
    marketplace: category.marketplace,
    label: `category "${category.name}" detail ${product.asin}`
  });
  await assertCategoryNotBlocked(page, category, pageNo, date);
  const detail = await recoverMissingCriticalMetrics(page, await readDetailWithRetry(page), {
    marketplace: category.marketplace,
    productUrl: product.productUrl,
    deadlineAt: options.deadlineAt,
    assertPageReady: () => assertCategoryNotBlocked(page, category, pageNo, date)
  });
  throwIfAborted(options.signal);
  const storeBrand = needsDetailStoreBrand(product, detail)
    ? await resolveBrandFromStorePage(page, detail.storeUrl, null, detail.title ?? product.title, {
        deadlineAt: options.deadlineAt,
        marketplace: category.marketplace
      })
    : undefined;
  return { ...detail, storeBrand, detailCollectedAt: new Date().toISOString() };
}

function applyBestSellerDetail(product: BestSellerProductInput, detail: DetailRankCacheValue): BestSellerProductInput {
  const currentPrice = preferCurrentPrice(product.currentPrice, detail.currentPrice);
  const brand = detail.brand ?? product.brand;
  return {
    ...product,
    title: detail.title ?? product.title,
    brand: needsDetailStoreBrand(product, detail) ? detail.storeBrand ?? brand : brand,
    couponText: detail.couponText,
    dealBadge: detail.dealBadge,
    rating: detail.rating ?? product.rating,
    currentPrice,
    originalPrice: resolveOriginalPrice(product.originalPrice, detail.originalPrice, currentPrice),
    currency: product.currentPrice === null && detail.currency ? detail.currency : product.currency,
    reviewCount: detail.reviewCount ?? product.reviewCount,
    iceType: detail.iceType ?? product.iceType ?? null,
    cardBadge: detail.cardBadge ?? product.cardBadge ?? null,
    boughtInPastMonth: detail.boughtInPastMonth ?? product.boughtInPastMonth ?? null,
    sellerText: detail.sellerText ?? product.sellerText ?? null,
    availabilityText: detail.availabilityText ?? product.availabilityText ?? null,
    ratingDistribution: detail.ratingDistribution ?? product.ratingDistribution ?? null,
    hasAplusContent: detail.hasAplusContent,
    hasVideo: detail.hasVideo,
    hasBrandStory: detail.hasBrandStory,
    dateFirstAvailable: detail.dateFirstAvailable,
    // Provenance for the badge/monthly-purchase fields: a null badge only means
    // "no badge" when this timestamp exists.
    detailCollectedAt: detail.detailCollectedAt
  };
}

export async function collectPageProductDetailRanks(
  context: BrowserContext,
  keyword: KeywordMonitor,
  products: SerpProductInput[],
  pageNo: number,
  date: string,
  detailLimit: number,
  detailRankCache: Map<string, DetailRankCacheValue>,
  options: DetailCollectOptions = {}
): Promise<{ products: SerpProductInput[]; collectedCount: number }> {
  throwIfAborted(options.signal);
  const detailBreaker = options.detailBreaker ?? new DetailFailureBreaker();
  if (detailBreaker.isTripped) {
    // A previous page of this job already hit the failure streak; the SERP rows
    // are complete, only the BSR/brand enrichment is skipped.
    return { products, collectedCount: 0 };
  }
  const canReadCache = !options.forceRefresh && detailCacheMaxItems() > 0;
  let inFlight = canReadCache ? pendingSearchDetails.get(detailRankCache) : undefined;
  if (canReadCache && !inFlight) {
    inFlight = new Map();
    pendingSearchDetails.set(detailRankCache, inFlight);
  }

  const keys = new Map(products.map((product) => [product, searchDetailCacheKey(keyword, date, product, options.detailCacheScope ?? "verified")]));
  const details = new Map<SerpProductInput, DetailRankCacheValue>();
  for (const [product, key] of keys) {
    const cached = canReadCache ? detailRankCache.get(key) : undefined;
    if (cached && canReuseSearchDetail(product, cached)) {
      details.set(product, cached);
      recordDetailCacheHit();
    }
  }
  const cappedLimit = Math.max(0, Math.min(detailLimit, maxDetailProducts()));
  const toCollect = prioritizeDetailCollection(products.filter((product) => !details.has(product))).slice(0, cappedLimit);

  let collectedCount = 0;
  await runDetailPageWorkers(context, toCollect, options.signal, async (product, readPage) => {
    if (detailBreaker.isTripped) {
      // Detail reads are failing back to back; keep the SERP card data intact.
      return;
    }
    const retrySkip = options.detailRetry?.shouldSkip(product.asin, keyword.marketplace);
    if (retrySkip) {
      console.log(`[Collector] Detail page skipped for ASIN ${product.asin}: ${retrySkip}`);
      return;
    }
    try {
      throwIfAborted(options.signal);
      if (!hasCollectionBudget(options.deadlineAt, DETAIL_PAGE_BUDGET_MS)) {
        // Keep the SERP card data (price/title/rating are already parsed from the
        // list page); only the BSR rank enrichment is dropped.
        return;
      }
      const key = keys.get(product)!;
      const cached = canReadCache ? detailRankCache.get(key) : undefined;
      if (cached && canReuseSearchDetail(product, cached)) {
        recordDetailCacheHit();
        details.set(product, cached);
        return;
      }
      const pending = inFlight?.get(key);
      if (pending) {
        // Another job may abort or fail in its own browser. Retry locally in that case.
        const shared = await abortableWait(pending, detailWaitSignal(options)).catch(() => undefined);
        throwIfAborted(options.signal);
        if (shared && canReuseSearchDetail(product, shared)) {
          recordDetailCacheHit();
          details.set(product, shared);
          return;
        }
        if (detailBreaker.isTripped || !hasCollectionBudget(options.deadlineAt, DETAIL_PAGE_BUDGET_MS)) return;
      }

      const request = readDetailWithBoundedRetry(
        product.productUrl,
        readPage,
        (page) => collectProductDetailRanks(page, keyword, product, pageNo, date, options),
        options
      );
      inFlight?.set(key, request);
      try {
        const detail = await request;
        throwIfAborted(options.signal);
        rememberDetailRanks(detailRankCache, key, detail);
        recordDetailCacheMiss();
        details.set(product, detail);
        collectedCount += 1;
        sharedDetailRequestPacer().recordSuccess();
        detailBreaker.recordSuccess();
        options.detailRetry?.recordSuccess(product.asin, keyword.marketplace);
      } finally {
        if (inFlight?.get(key) === request) inFlight.delete(key);
      }
    } catch (error) {
      throwIfAborted(options.signal);
      const classified = classifyCollectionError(error);
      if (classified.category === "blocked" || classified.category === "throttled") {
        sharedDetailRequestPacer().noteBlock(classified.retryAfterMs);
      }
      if (shouldRecordDetailRetryFailure(classified.category)) {
        options.detailRetry?.recordFailure(product.asin, keyword.marketplace, firstErrorLine(error));
      }
      if (detailBreaker.recordFailure(breakerKindForCategory(classified.category))) {
        console.warn(
          `[Collector] Detail collection stopped for keyword "${keyword.keyword}" after ${detailBreaker.threshold} ` +
            `consecutive failures; keeping the ${products.length} SERP rows of page ${pageNo}. Last error: ${firstErrorLine(error)}`
        );
      }
      if (isFatalDetailError(error)) {
        throw error;
      }
      console.warn(`[Collector] Detail rank collection failed for ASIN ${product.asin}:`, error);
    }
  });

  return {
    products: products.map((product) => {
      const detail = details.get(product);
      return detail ? applySearchDetailRanks(product, detail) : product;
    }),
    collectedCount
  };
}

function canReuseSearchDetail(product: SerpProductInput, detail: DetailRankCacheValue): boolean {
  return detail.storeBrand !== undefined || !needsDetailStoreBrand(product, detail);
}

/** One-line error text for collector logs (Playwright errors carry multi-line call logs). */
function firstErrorLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split(/\r?\n/).find((line) => line.trim())?.trim() ?? message;
}

async function collectProductDetailRanks(
  page: Page,
  keyword: KeywordMonitor,
  product: SerpProductInput,
  pageNo: number,
  date: string,
  options: AbortableCollectOptions = {}
): Promise<DetailRankCacheValue> {
  throwIfAborted(options.signal);
  await openDetailPage(page, product.productUrl, {
    deadlineAt: options.deadlineAt,
    marketplace: keyword.marketplace,
    label: `keyword "${keyword.keyword}" detail ${product.asin}`
  });
  await assertNotBlocked(page, keyword, pageNo, date);
  const detail = await recoverMissingCriticalMetrics(page, await readDetailWithRetry(page), {
    marketplace: keyword.marketplace,
    zipCode: keyword.zipCode,
    productUrl: product.productUrl,
    deadlineAt: options.deadlineAt,
    assertPageReady: () => assertNotBlocked(page, keyword, pageNo, date)
  });
  throwIfAborted(options.signal);
  const detailCollectedAt = new Date().toISOString();
  const storeBrand = needsDetailStoreBrand(product, detail)
    ? await resolveBrandFromStorePage(page, detail.storeUrl, null, detail.title ?? product.title, {
        deadlineAt: options.deadlineAt,
        marketplace: keyword.marketplace
      })
    : undefined;
  throwIfAborted(options.signal);
  return { ...detail, storeBrand, detailCollectedAt };
}
