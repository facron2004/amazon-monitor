import type { Browser, BrowserContext, Page } from "playwright";
import type { BestSellerProductInput, CategoryMonitor } from "@amazon-monitor/shared";
import { abortableWait, type AbortableCollectOptions, throwIfAborted } from "./abort.js";
import {
  acquireAmazonBrowser,
  closeBrowser,
  getBrowserProxyUrl,
  launchAmazonBrowser,
  reportBrowserProxyFailure,
  reportBrowserProxySuccess
} from "./browser.js";
import type { BrowserLease } from "./browser-lease.js";
import {
  acceptLanguage,
  bestSellerMinScrollPasses,
  bestSellerScrollDelayMs,
  bestSellerScrollPasses,
  bestSellerStablePasses,
  bestSellerViewportHeight,
  bestSellerViewportWidth,
  marketplaceLocale,
  normalizeMarketplaceHost
} from "./config.js";
import { closeAmazonContext, createAmazonContext, deliveryZipTarget, hasVerifiedDeliveryZip, marketplaceCurrency } from "./context.js";
import { DETAIL_PAGE_BUDGET_MS, hasCollectionBudget, SCROLL_PASS_BUDGET_MS } from "./deadline.js";
import { collectBestSellerDetailBatch, type BestSellerDetailCacheValue, type DetailCollectOptions } from "./detail-collector.js";
import { isMarketplaceRedirectError } from "./marketplace-fidelity.js";
import { assertCategoryNotBlocked } from "./page-guards.js";
import { probeBestSellerCards, type BestSellerCardCounts } from "./parsers/bestseller-card-parser.js";
import { ProxyPool } from "./proxy-pool.js";
import { sharedDetailRequestPacer } from "./request-pacer.js";
import { classifyCollectionError, isAmazonBlockError, isAmazonThrottleError } from "./retry.js";

export interface CollectedBestSellerPage {
  pageNo: number;
  products: BestSellerProductInput[];
  url: string;
  retryCount?: number;
}

export async function extractBestSellerCardsWithScroll(
  page: Page,
  category: CategoryMonitor,
  pageNo: number,
  date: string,
  expectedOnPage: number,
  seenAsins: ReadonlySet<string>,
  options: AbortableCollectOptions = {}
): Promise<BestSellerProductInput[]> {
  let previousCounts: BestSellerCardCounts | undefined;
  let stablePasses = 0;
  const maxPasses = bestSellerScrollPasses();
  const minPasses = Math.min(maxPasses, bestSellerMinScrollPasses());
  const stableLimit = bestSellerStablePasses();
  const scope = { topN: category.crawlTopN, seenAsins: [...seenAsins], expectedOnPage };

  for (let pass = 0; ; pass += 1) {
    throwIfAborted(options.signal);
    // Read the current cards before returning when the budget prevents another scroll.
    const finalPass = pass === maxPasses || !hasCollectionBudget(options.deadlineAt, SCROLL_PASS_BUDGET_MS);
    const result = await page.evaluate(probeBestSellerCards, {
      categoryName: category.name,
      categoryUrl: category.categoryUrl,
      probe: {
        ...scope,
        previousCounts,
        finalPass,
        stopOnStable: pass >= minPasses && stablePasses + 1 >= stableLimit
      }
    });
    if (Array.isArray(result)) return result;
    const countHasSettled = result.inRange === previousCounts?.inRange && result.unseen === previousCounts.unseen;
    stablePasses = countHasSettled ? stablePasses + 1 : 0;
    previousCounts = result;

    await scrollBestSellerPage(page, pass);
    await abortableWait(page.waitForTimeout(bestSellerScrollDelayMs()).catch(() => undefined), options.signal);
    await assertCategoryNotBlocked(page, category, pageNo, date);
  }
}

export async function createBestSellerContext(browser: Browser, marketplace: string, signal?: AbortSignal): Promise<BrowserContext> {
  const locale = marketplaceLocale(marketplace);
  const currency = marketplaceCurrency(marketplace);
  const domain = `.${normalizeMarketplaceHost(marketplace).replace(/^www\./, "")}`;
  const currencyCookie = currency ? [{ name: "i18n-prefs", value: currency, domain, path: "/" }] : undefined;
  const context = await createAmazonContext(browser, {
    locale,
    acceptLanguage: acceptLanguage(locale),
    marketplace,
    signal,
    initialCookies: currencyCookie,
    viewport: {
      width: bestSellerViewportWidth(),
      height: bestSellerViewportHeight()
    }
  });
  try {
    if (currencyCookie && typeof context.addCookies === "function") {
      await context.addCookies(currencyCookie);
    }
    return context;
  } catch (error) {
    await closeAmazonContext(context);
    throw error;
  }
}

function shouldRotateRecoveryBrowser(sharedBrowser?: Browser): boolean {
  if (!sharedBrowser) {
    return false;
  }
  if (typeof getBrowserProxyUrl === "function" && getBrowserProxyUrl(sharedBrowser) !== null) {
    return true;
  }
  const diag = ProxyPool.getInstance().getDiagnostics();
  return diag.configuredStaticProxies > 0 || diag.dynamicApiConfigured;
}

export async function recoverMissingCriticalMetricsInFreshContext(
  category: CategoryMonitor,
  pages: Array<Pick<CollectedBestSellerPage, "pageNo" | "products">>,
  date: string,
  sharedBrowser?: Browser,
  options: DetailCollectOptions = {},
  detailCache?: Map<string, BestSellerDetailCacheValue>
): Promise<void> {
  throwIfAborted(options.signal);
  if (options.detailBreaker?.isTripped || !hasCollectionBudget(options.deadlineAt, DETAIL_PAGE_BUDGET_MS)) {
    return;
  }
  const pending = pages.flatMap((page) =>
    page.products
      .filter((product) => shouldRecoverCriticalMetrics(product))
      .map((product) => ({ pageNo: page.pageNo, product }))
  );
  if (pending.length === 0) {
    return;
  }

  let lease: BrowserLease | undefined;
  let browser: Browser;
  let ownsLaunchedBrowser = false;
  if (shouldRotateRecoveryBrowser(sharedBrowser)) {
    lease = await acquireAmazonBrowser();
    browser = lease.browser;
  } else if (sharedBrowser) {
    // Direct connection: reuse the caller's browser while rotating cookies/fingerprint via fresh context.
    browser = sharedBrowser;
  } else {
    browser = await launchAmazonBrowser();
    ownsLaunchedBrowser = true;
  }

  let context: BrowserContext | undefined;
  try {
    if (!hasCollectionBudget(options.deadlineAt, DETAIL_PAGE_BUDGET_MS)) return;
    context = await createBestSellerContext(browser, category.marketplace, options.signal);
    const detailCacheScope = hasVerifiedDeliveryZip(context, deliveryZipTarget(category.marketplace))
      ? "verified"
      : "unverified";
    const recoveredResults = await collectBestSellerDetailBatch(
      context,
      category,
      pending,
      date,
      { ...options, detailCacheScope, detailCacheOrgId: category.orgId },
      detailCache
    );
    reportBrowserProxySuccess(browser);

    const recoveredByAsin = new Map<string, BestSellerProductInput>();
    for (const recovered of recoveredResults) {
      recoveredByAsin.set(recovered.asin, recovered);
    }

    for (const page of pages) {
      page.products = page.products.map((product) => recoveredByAsin.get(product.asin) ?? product);
    }
  } catch (error) {
    throwIfAborted(options.signal);
    const classified = classifyCollectionError(error);
    if (isAmazonBlockError(error) || isAmazonThrottleError(error)) {
      sharedDetailRequestPacer().noteBlock(classified.retryAfterMs);
    }
    if (
      isAmazonBlockError(error) ||
      isAmazonThrottleError(error) ||
      isMarketplaceRedirectError(error) ||
      classified.category === "proxy_exhausted" ||
      classified.category === "network"
    ) {
      reportBrowserProxyFailure(browser);
    }
    console.warn(
      `[Collector] Best Sellers critical-metric recovery stopped for "${category.name}": ${
        error instanceof Error ? error.message.split(/\r?\n/)[0] : String(error)
      }`
    );
  } finally {
    await closeAmazonContext(context);
    if (lease) {
      lease.release();
    } else if (ownsLaunchedBrowser) {
      await closeBrowser(browser);
    }
  }
}

export function shouldRecoverCriticalMetrics(product: BestSellerProductInput): boolean {
  return Boolean(product.productUrl) && (product.rating === null || product.reviewCount === null);
}

async function scrollBestSellerPage(page: Page, pass: number): Promise<void> {
  await page.evaluate(({ pass: currentPass }) => {
    const selectors = [
      '[data-testid="product-card"]',
      "#gridItemRoot",
      ".zg-grid-general-faceout",
      ".p13n-sc-uncoverable-faceout",
      ".zg-item-immersion",
      '#zg-ordered-list [data-asin]:not([data-asin=""]), .p13n-gridRow [data-asin]:not([data-asin=""]), main [data-asin]:not([data-asin=""])'
    ];
    const cards = Array.from(new Set(selectors.flatMap((selector) => Array.from(document.querySelectorAll<HTMLElement>(selector)))));
    const targetIndex = Math.min(cards.length - 1, Math.max(0, currentPass * 8 + 7));
    cards[targetIndex]?.scrollIntoView({ block: "center", inline: "nearest" });
    window.scrollBy(0, Math.max(700, Math.floor(window.innerHeight * 0.9)));
    if (currentPass % 4 === 3) {
      window.scrollTo(0, document.body.scrollHeight);
    }
  }, { pass });
  await page.mouse.wheel(0, Math.max(700, Math.floor(bestSellerViewportHeight() * 0.8))).catch(() => undefined);
}
