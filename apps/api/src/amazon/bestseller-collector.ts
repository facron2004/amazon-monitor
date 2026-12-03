import type { BestSellerProductInput, CategoryMonitor } from "@amazon-monitor/shared";
import type { BrowserContext } from "playwright";
import { abortableDelay, abortableWait, type AbortableCollectOptions, throwIfAborted } from "./abort.js";
import { acquireAmazonBrowser, installCategoryResourceBlocker, waitForNetworkIdleIfEnabled } from "./browser.js";
import {
  bestSellerExtraPages,
  bestSellerPageSize,
  categoryRetryCount,
  pageDelayMs,
  searchRetryDelayMs,
  timeoutMs
} from "./config.js";
import { collectMissingBestSellerDetails, type BestSellerDetailCacheValue } from "./detail-collector.js";
import { DetailFailureBreaker } from "./detail-failure-breaker.js";
import { closeAmazonContext } from "./context.js";
import { boundedTimeoutMs, canStartFirstListPage, hasCollectionBudget, LIST_PAGE_BUDGET_MS } from "./deadline.js";
import { assertMarketplaceFidelity } from "./marketplace-fidelity.js";
import { assertCategoryNotBlocked, saveCategoryCollectorScreenshot, waitForBestSellerCards } from "./page-guards.js";
import {
  createBestSellerContext,
  extractBestSellerCardsWithScroll,
  recoverMissingCriticalMetricsInFreshContext,
  type CollectedBestSellerPage
} from "./bestseller-collector-support.js";
import { formatDuration } from "../log.js";
import { isOptionalBestSellerPageEnd, isRetryableCategoryError } from "./retry.js";
import { buildBestSellerPageUrl } from "./urls.js";

const sharedBestSellerDetailCache = new Map<string, BestSellerDetailCacheValue>();

export class PlaywrightAmazonBestSellerCollector {
  // Shared across instances: reruns on the same day/location reuse detail reads.
  private readonly detailCache = sharedBestSellerDetailCache;

  async collect(category: CategoryMonitor, date: string, options: AbortableCollectOptions = {}): Promise<CollectedBestSellerPage[]> {
    const label = `Category "${category.name}"`;
    if (!canStartFirstListPage(options, label)) return [];
    const lease = await acquireAmazonBrowser();
    const browser = lease.browser;
    let context: BrowserContext | undefined;

    try {
      if (!canStartFirstListPage(options, label)) return [];
      context = await createBestSellerContext(browser, category.marketplace, options.signal);
      if (!canStartFirstListPage(options, label)) return [];

      const page = await context.newPage();
      await installCategoryResourceBlocker(page);
      const pages: CollectedBestSellerPage[] = [];
      const requiredPageCount = Math.max(1, Math.ceil(category.crawlTopN / bestSellerPageSize()));
      const maxPageCount = requiredPageCount + bestSellerExtraPages();
      const seenAsins = new Set<string>();
      // Shared across the list pages and the recovery pass of this job.
      const detailBreaker = new DetailFailureBreaker();
      // Phase timing for the job summary (list/scroll vs detail-page work).
      const startedAt = Date.now();
      let listMs = 0;
      let detailMs = 0;
      let cardCount = 0;
      let collected = 0;

      for (let pageNo = 1; pageNo <= maxPageCount && collected < category.crawlTopN; pageNo += 1) {
        throwIfAborted(options.signal);
        if (!hasCollectionBudget(options.deadlineAt, LIST_PAGE_BUDGET_MS)) {
          // Out of budget: return the pages already collected. The pipeline grades
          // the result (ok / partial) and keeps the data.
          console.warn(
            `[Collector] Category "${category.name}" stopped after ${pages.length}/${maxPageCount} page(s): job time budget exhausted.`
          );
          break;
        }
        const url = buildBestSellerPageUrl(category.categoryUrl, pageNo);
        const listStartedAt = Date.now();
        let newInRange: BestSellerProductInput[] = [];
        let loadedUrl = url;
        let reachedOptionalEnd = false;
        let retryCount = 0;

        for (let attempt = 1; attempt <= categoryRetryCount(); attempt += 1) {
          try {
            throwIfAborted(options.signal);
            const navigationTimeout = boundedTimeoutMs(options.deadlineAt, timeoutMs());
            await page.goto(url, { waitUntil: "domcontentloaded", timeout: navigationTimeout });
            await waitForNetworkIdleIfEnabled(page, navigationTimeout);
            await assertMarketplaceFidelity(page, category.marketplace, `category "${category.name}" page ${pageNo}`);
            await assertCategoryNotBlocked(page, category, pageNo, date);
            await waitForBestSellerCards(page, category, pageNo, date, navigationTimeout);
            const expectedOnPage = Math.min(bestSellerPageSize(), category.crawlTopN - collected);
            newInRange = await extractBestSellerCardsWithScroll(page, category, pageNo, date, expectedOnPage, seenAsins, options);
            if (newInRange.length === 0) {
              if (pageNo > requiredPageCount && collected > 0) {
                reachedOptionalEnd = true;
                break;
              }
              // Re-check for an unrecognised challenge before spending a retry on it.
              await assertCategoryNotBlocked(page, category, pageNo, date);
              const screenshot = await saveCategoryCollectorScreenshot(page, category, pageNo, date, "empty");
              throw new Error(`Amazon Best Sellers returned zero new product cards for "${category.name}" page ${pageNo}. Screenshot: ${screenshot}`);
            }
            if (newInRange.length < expectedOnPage && attempt < categoryRetryCount()) {
              throw new Error(
                `Amazon Best Sellers short page for "${category.name}" page ${pageNo}: expected ${expectedOnPage}, collected ${newInRange.length}.`
              );
            }
            loadedUrl = page.url();
            break;
          } catch (error) {
            if (isOptionalBestSellerPageEnd(error, pageNo, requiredPageCount, collected)) {
              reachedOptionalEnd = true;
              break;
            }
            if (attempt >= categoryRetryCount() || !isRetryableCategoryError(error)) {
              throw error;
            }
            retryCount += 1;
            await abortableDelay(searchRetryDelayMs() * attempt, options.signal);
            await page.goto("about:blank", { waitUntil: "domcontentloaded", timeout: 5000 }).catch(() => undefined);
          }
        }

        listMs += Date.now() - listStartedAt;
        if (reachedOptionalEnd) {
          break;
        }
        for (const product of newInRange) {
          seenAsins.add(product.asin);
        }
        collected += newInRange.length;
        cardCount += newInRange.length;
        pages.push({ pageNo, products: newInRange, url: loadedUrl, retryCount });

        if (pageNo < maxPageCount && collected < category.crawlTopN) {
          await abortableWait(page.waitForTimeout(pageDelayMs()), options.signal);
        }
      }

      const detailStartedAt = Date.now();
      for (const collectedPage of pages) {
        throwIfAborted(options.signal);
        collectedPage.products = await collectMissingBestSellerDetails(context, category, collectedPage.products, collectedPage.pageNo, date, this.detailCache, { ...options, detailBreaker });
      }
      await recoverMissingCriticalMetricsInFreshContext(category, pages, date, browser, { ...options, detailBreaker });
      detailMs += Date.now() - detailStartedAt;
      const detailCount = pages.reduce(
        (sum, page) => sum + page.products.filter((product) => Boolean(product.detailCollectedAt)).length,
        0
      );
      console.log(
        `[Collector] Category "${category.name}" done in ${formatDuration(Date.now() - startedAt)}: ` +
          `${pages.length} pages, ${cardCount} cards, ${detailCount} detail reads ` +
          `(list ${formatDuration(listMs)}, detail ${formatDuration(detailMs)})`
      );

      options.onPhaseStats?.({ pageCount: pages.length, cardCount, detailCount: collected, listMs, detailMs });
      return pages;
    } finally {
      await closeAmazonContext(context);
      lease.release();
    }
  }
}
