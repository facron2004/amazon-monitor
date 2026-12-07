import type { Browser, BrowserContext, Page } from "playwright";
import type { BestSellerProductInput, CategoryMonitor } from "@amazon-monitor/shared";
import { abortableWait, type AbortableCollectOptions, throwIfAborted } from "./abort.js";
import { closeBrowser, launchAmazonBrowser } from "./browser.js";
import {
  bestSellerMinScrollPasses,
  bestSellerScrollDelayMs,
  bestSellerScrollPasses,
  bestSellerStablePasses,
  bestSellerViewportHeight,
  bestSellerViewportWidth,
  normalizeMarketplaceHost
} from "./config.js";
import { closeAmazonContext, createAmazonContext, marketplaceCurrency } from "./context.js";
import { DETAIL_PAGE_BUDGET_MS, hasCollectionBudget, SCROLL_PASS_BUDGET_MS } from "./deadline.js";
import { collectBestSellerDetailBatch, type DetailCollectOptions } from "./detail-collector.js";
import { assertCategoryNotBlocked } from "./page-guards.js";
import { probeBestSellerCards, type BestSellerCardCounts } from "./parsers/bestseller-card-parser.js";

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
    await abortableWait(page.waitForTimeout(bestSellerScrollDelayMs()), options.signal);
    await assertCategoryNotBlocked(page, category, pageNo, date);
  }
}

export async function createBestSellerContext(browser: Browser, marketplace: string, signal?: AbortSignal): Promise<BrowserContext> {
  const context = await createAmazonContext(browser, {
    locale: "en-US",
    acceptLanguage: "en-US,en;q=0.9",
    marketplace,
    signal,
    viewport: {
      width: bestSellerViewportWidth(),
      height: bestSellerViewportHeight()
    }
  });
  try {
    const currency = marketplaceCurrency(marketplace);
    if (currency) {
      const domain = `.${normalizeMarketplaceHost(marketplace).replace(/^www\./, "")}`;
      await context.addCookies([{ name: "i18n-prefs", value: currency, domain, path: "/" }]);
    }
    return context;
  } catch (error) {
    await closeAmazonContext(context);
    throw error;
  }
}

export async function recoverMissingCriticalMetricsInFreshContext(
  category: CategoryMonitor,
  pages: Array<Pick<CollectedBestSellerPage, "pageNo" | "products">>,
  date: string,
  sharedBrowser?: Browser,
  options: DetailCollectOptions = {}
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

  // Reuse the caller's browser when available — a fresh *context* on the same
  // browser still rotates cookies/fingerprint (the actual anti-detection win),
  // while avoiding the cost of a second browser launch.
  const browser = sharedBrowser ?? (await launchAmazonBrowser());
  const ownsBrowser = sharedBrowser === undefined;
  let context: BrowserContext | undefined;
  try {
    if (!hasCollectionBudget(options.deadlineAt, DETAIL_PAGE_BUDGET_MS)) return;
    context = await createBestSellerContext(browser, category.marketplace, options.signal);
    const recoveredResults = await collectBestSellerDetailBatch(context, category, pending, date, options);

    const recoveredByAsin = new Map<string, BestSellerProductInput>();
    for (const recovered of recoveredResults) {
      recoveredByAsin.set(recovered.asin, recovered);
    }

    for (const page of pages) {
      page.products = page.products.map((product) => recoveredByAsin.get(product.asin) ?? product);
    }
  } finally {
    await closeAmazonContext(context);
    if (ownsBrowser) {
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
      ".zg-grid-general-faceout",
      ".p13n-sc-uncoverable-faceout",
      "#gridItemRoot",
      ".zg-item-immersion",
      '[data-asin]:not([data-asin=""])'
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
