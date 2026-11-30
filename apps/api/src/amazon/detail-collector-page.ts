import type { BrowserContext, Page } from "playwright";
import { setDeliveryZipCode, waitForNetworkIdleIfEnabled } from "./browser.js";
import { defaultZipCode, detailSettleMs, detailTimeoutMs, normalizeMarketplaceHost } from "./config.js";
import { hasWeakBrandValue } from "./brand-quality.js";
import { extractProductDetailRanks, type RequiredDetailMetrics } from "./parsers/product-detail-parser.js";
import { extractStorePageBrand } from "./parsers/store-brand-parser.js";

export type DetailPayload = ReturnType<typeof extractProductDetailRanks>;

const deliveryZipRecoveries = new WeakMap<BrowserContext, { target: string; attempt: Promise<boolean> }>();

export async function readDetailWithRetry(page: Page): Promise<DetailPayload> {
  const detail = await page.evaluate(extractProductDetailRanks);
  if (detail.rating !== null && detail.reviewCount !== null) {
    return detail;
  }

  return mergeDetailPayload(detail, await readLateMetrics(page, detail));
}

export async function openDetailPage(page: Page, productUrl: string): Promise<void> {
  await page.goto(productUrl, { waitUntil: "domcontentloaded", timeout: detailTimeoutMs() });
  await waitForNetworkIdleIfEnabled(page, detailTimeoutMs());
  await page.waitForTimeout(detailSettleMs());
}

export async function recoverMissingCriticalMetrics(
  page: Page,
  detail: DetailPayload,
  options: {
    marketplace: string;
    zipCode?: string | null;
    productUrl: string;
    assertPageReady(): Promise<void>;
  }
): Promise<DetailPayload> {
  if (!hasMissingCriticalMetrics(detail)) {
    return detail;
  }

  await reapplyDeliveryZipForContext(page, options.marketplace, options.zipCode);
  await openDetailPage(page, options.productUrl);
  await options.assertPageReady();
  return mergeDetailPayload(detail, await readDetailWithRetry(page));
}

async function reapplyDeliveryZipForContext(page: Page, marketplace: string, zipCode?: string | null): Promise<void> {
  // A collection context shares the delivery cookies across all its product pages.
  const context = page.context();
  const target = `${normalizeMarketplaceHost(marketplace)}|${defaultZipCode(zipCode)}`;
  const previous = deliveryZipRecoveries.get(context);
  if (previous?.target === target && await previous.attempt) return;

  const recovery = {
    target,
    attempt: setDeliveryZipCode(page, marketplace, zipCode).then(() => true, () => false)
  };
  deliveryZipRecoveries.set(context, recovery);
  if (!(await recovery.attempt) && deliveryZipRecoveries.get(context) === recovery) {
    deliveryZipRecoveries.delete(context);
  }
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
  title: string
): Promise<string | null> {
  const resolvedStoreUrl = storeUrl;
  if (!resolvedStoreUrl || !shouldVerifyBrandThroughStore(resolvedStoreUrl, currentBrand, title)) {
    return currentBrand;
  }

  try {
    await page.goto(resolvedStoreUrl, { waitUntil: "domcontentloaded", timeout: detailTimeoutMs() });
    await waitForNetworkIdleIfEnabled(page, detailTimeoutMs());
    await page.waitForTimeout(detailSettleMs());
    const storeBrand = await page.evaluate(extractStorePageBrand);
    return hasWeakBrandValue(storeBrand, title) ? currentBrand : storeBrand ?? currentBrand;
  } catch {
    return currentBrand;
  }
}

async function readLateMetrics(page: Page, initial: DetailPayload): Promise<DetailPayload> {
  const reviewSection = page
    .locator(
      "#acrCustomerReviewText, #acrCustomerReviewLink span, [data-hook='total-review-count'], #averageCustomerReviews .a-icon-alt, [data-hook='rating-out-of-text']"
    )
    .first();
  await reviewSection.waitFor({ state: "visible", timeout: 2000 }).catch(() => undefined);

  const readWhenReady: (required: RequiredDetailMetrics) => DetailPayload | null = extractProductDetailRanks;
  const required = { rating: initial.rating === null, reviewCount: initial.reviewCount === null };
  const ready = await page.waitForFunction(readWhenReady, required, { polling: 100, timeout: 1200 }).catch(() => null);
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
    bestsellerRanks: retried.bestsellerRanks.length > 0 ? retried.bestsellerRanks : detail.bestsellerRanks
  };
}

function shouldVerifyBrandThroughStore(storeUrl: string | null | undefined, brand: string | null | undefined, title: string): boolean {
  return Boolean(storeUrl) && hasWeakBrandValue(brand, title);
}
