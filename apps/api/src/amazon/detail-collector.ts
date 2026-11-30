import type { BrowserContext, Page } from "playwright";
import type { BestSellerProductInput, CategoryMonitor, KeywordMonitor, SerpProductInput } from "@amazon-monitor/shared";
import { abortableWait, type AbortableCollectOptions, throwIfAborted } from "./abort.js";
import { bestSellerDetailTopN, detailCacheMaxItems, maxDetailProducts } from "./config.js";
import { runDetailPageWorkers } from "./detail-page-workers.js";
import { assertCategoryNotBlocked, assertNotBlocked } from "./page-guards.js";
import {
  applyCachedBestSellerDetails,
  applySearchDetailRanks,
  detailCacheKey,
  needsSearchStoreBrand,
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

type PendingSearchDetails = Map<string, Promise<DetailRankCacheValue>>;
const pendingSearchDetails = new WeakMap<Map<string, DetailRankCacheValue>, PendingSearchDetails>();

export async function collectMissingBestSellerDetails(
  context: BrowserContext,
  category: CategoryMonitor,
  products: BestSellerProductInput[],
  pageNo: number,
  date: string,
  detailCache: Map<string, BestSellerDetailCacheValue>,
  options: AbortableCollectOptions = {}
): Promise<BestSellerProductInput[]> {
  throwIfAborted(options.signal);
  const forceRefresh = options.forceRefresh === true;
  const cacheKeyFor = (product: BestSellerProductInput) => detailCacheKey(date, category.marketplace, product.asin);
  const withCachedDetails = forceRefresh
    ? products
    : products.map((product) => applyCachedBestSellerDetails(product, detailCache.get(cacheKeyFor(product))));
  // Cap how many detail pages we open per best-seller task. `crawlTopN=100`
  // used to launch 100 detail pages serially through `detailConcurrency=3`,
  // which dominated total runtime for large categories. We still visit the
  // top N (env-tunable) — products past the cap keep whatever data the
  // best-seller card already exposed (rank/title/price).
  const detailCap = Math.max(1, Math.min(bestSellerDetailTopN(), maxDetailProducts()));
  const candidates = withCachedDetails.filter(
    (product) => shouldCollectBestSellerDetails(product) && (forceRefresh || !detailCache.has(cacheKeyFor(product)))
  );
  const missing = prioritizeDetailCollection(candidates).slice(0, detailCap);
  if (missing.length === 0) {
    return withCachedDetails;
  }

  const enriched = await collectBestSellerDetailBatch(
    context, category, missing.map((product) => ({ product, pageNo })), date, options, detailCache
  );
  const enrichedByAsin = new Map(enriched.map((product) => [product.asin, product]));
  return withCachedDetails.map((product) => enrichedByAsin.get(product.asin) ?? product);
}

export function collectBestSellerDetailBatch(
  context: BrowserContext,
  category: CategoryMonitor,
  items: Array<{ product: BestSellerProductInput; pageNo: number }>,
  date: string,
  options: AbortableCollectOptions,
  detailCache?: Map<string, BestSellerDetailCacheValue>
): Promise<BestSellerProductInput[]> {
  return runDetailPageWorkers(context, items, options.signal, async ({ product, pageNo }, readPage) => {
    try {
      throwIfAborted(options.signal);
      const enrichedProduct = await readPage(product.productUrl, (page) =>
        collectBestSellerProductDetails(page, category, product, pageNo, date, options)
      );
      detailCache?.set(detailCacheKey(date, category.marketplace, product.asin), pickBestSellerDetail(enrichedProduct));
      return enrichedProduct;
    } catch {
      throwIfAborted(options.signal);
      return product;
    }
  });
}

async function collectBestSellerProductDetails(
  page: Page,
  category: CategoryMonitor,
  product: BestSellerProductInput,
  pageNo: number,
  date: string,
  options: AbortableCollectOptions = {}
): Promise<BestSellerProductInput> {
  throwIfAborted(options.signal);
  await openDetailPage(page, product.productUrl);
  await assertCategoryNotBlocked(page, category, pageNo, date);
  const detail = await recoverMissingCriticalMetrics(page, await readDetailWithRetry(page), {
    marketplace: category.marketplace,
    productUrl: product.productUrl,
    assertPageReady: () => assertCategoryNotBlocked(page, category, pageNo, date)
  });
  throwIfAborted(options.signal);
  const detailTitle = detail.title ?? product.title;
  const brand = await resolveBrandFromStorePage(page, detail.storeUrl, detail.brand ?? product.brand, detailTitle);
  const currentPrice = preferCurrentPrice(product.currentPrice, detail.currentPrice);
  return {
    ...product,
    title: detailTitle,
    brand,
    couponText: detail.couponText,
    dealBadge: detail.dealBadge,
    rating: detail.rating ?? product.rating,
    currentPrice,
    originalPrice: resolveOriginalPrice(product.originalPrice, detail.originalPrice, currentPrice),
    currency: product.currentPrice === null && detail.currency ? detail.currency : product.currency,
    reviewCount: detail.reviewCount ?? product.reviewCount,
    iceType: detail.iceType ?? product.iceType ?? null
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
  options: AbortableCollectOptions = {}
): Promise<{ products: SerpProductInput[]; collectedCount: number }> {
  throwIfAborted(options.signal);
  const canReadCache = !options.forceRefresh && detailCacheMaxItems() > 0;
  let inFlight = canReadCache ? pendingSearchDetails.get(detailRankCache) : undefined;
  if (canReadCache && !inFlight) {
    inFlight = new Map();
    pendingSearchDetails.set(detailRankCache, inFlight);
  }

  const keys = new Map(products.map((product) => [product, searchDetailCacheKey(keyword, date, product)]));
  const details = new Map<SerpProductInput, DetailRankCacheValue>();
  for (const [product, key] of keys) {
    const cached = canReadCache ? detailRankCache.get(key) : undefined;
    if (cached && canReuseSearchDetail(product, cached)) details.set(product, cached);
  }
  const toCollect = prioritizeDetailCollection(products.filter((product) => !details.has(product)))
    .slice(0, Math.max(0, detailLimit));

  let collectedCount = 0;
  await runDetailPageWorkers(context, toCollect, options.signal, async (product, readPage) => {
    try {
      throwIfAborted(options.signal);
      const key = keys.get(product)!;
      const cached = canReadCache ? detailRankCache.get(key) : undefined;
      if (cached && canReuseSearchDetail(product, cached)) {
        details.set(product, cached);
        return;
      }
      const pending = inFlight?.get(key);
      if (pending) {
        // Another job may abort or fail in its own browser. Retry locally in that case.
        const shared = await abortableWait(pending, options.signal).catch(() => undefined);
        throwIfAborted(options.signal);
        if (shared && canReuseSearchDetail(product, shared)) {
          details.set(product, shared);
          return;
        }
      }

      const request = readPage(product.productUrl, (page) =>
        collectProductDetailRanks(page, keyword, product, pageNo, date, options)
      );
      inFlight?.set(key, request);
      try {
        const detail = await request;
        throwIfAborted(options.signal);
        rememberDetailRanks(detailRankCache, key, detail);
        details.set(product, detail);
        collectedCount += 1;
      } finally {
        if (inFlight?.get(key) === request) inFlight.delete(key);
      }
    } catch (error) {
      throwIfAborted(options.signal);
      if (error instanceof Error && error.message.includes("Amazon blocked collection")) {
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
  return detail.storeBrand !== undefined || !needsSearchStoreBrand(product, detail);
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
  await openDetailPage(page, product.productUrl);
  await assertNotBlocked(page, keyword, pageNo, date);
  const detail = await recoverMissingCriticalMetrics(page, await readDetailWithRetry(page), {
    marketplace: keyword.marketplace,
    zipCode: keyword.zipCode,
    productUrl: product.productUrl,
    assertPageReady: () => assertNotBlocked(page, keyword, pageNo, date)
  });
  throwIfAborted(options.signal);
  const detailCollectedAt = new Date().toISOString();
  const storeBrand = needsSearchStoreBrand(product, detail)
    ? await resolveBrandFromStorePage(page, detail.storeUrl, null, detail.title ?? product.title)
    : undefined;
  throwIfAborted(options.signal);
  return { ...detail, storeBrand, detailCollectedAt };
}
