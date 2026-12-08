import type { BestSellerProductInput, CategoryMonitor } from "@amazon-monitor/shared";
import type { BrowserContext, Page } from "playwright";
import { abortableDelay, abortableWait, type AbortableCollectOptions, throwIfAborted } from "./abort.js";
import {
  acquireAmazonBrowser,
  getBrowserProxyUrl,
  installCategoryResourceBlocker,
  reportBrowserProxyFailure,
  reportBrowserProxySuccess,
  waitForNetworkIdleIfEnabled
} from "./browser.js";
import {
  bestSellerExtraPages,
  bestSellerPageSize,
  categoryRetryCount,
  defaultZipCode,
  pageDelayMs,
  retryJitterRatio,
  searchRetryDelayMs,
  timeoutMs
} from "./config.js";
import { collectMissingBestSellerDetails, type BestSellerDetailCacheValue } from "./detail-collector.js";
import { DetailFailureBreaker } from "./detail-failure-breaker.js";
import { closeAmazonContext, deliveryZipTarget, hasVerifiedDeliveryZip } from "./context.js";
import { boundedTimeoutMs, canStartFirstListPage, hasCollectionBudget, LIST_PAGE_BUDGET_MS } from "./deadline.js";
import { assertMarketplaceFidelity, isMarketplaceRedirectError } from "./marketplace-fidelity.js";
import {
  AmazonSignInWallError,
  assertCategoryNotBlocked,
  assertResponseNotThrottled,
  saveCategoryCollectorScreenshot,
  waitForBestSellerCards
} from "./page-guards.js";
import {
  createBestSellerContext,
  extractBestSellerCardsWithScroll,
  recoverMissingCriticalMetricsInFreshContext,
  type CollectedBestSellerPage
} from "./bestseller-collector-support.js";
import { ProxyPool } from "./proxy-pool.js";
import { formatDuration } from "../log.js";
import { jitteredDelayMs, sharedCategoryRequestPacer } from "./request-pacer.js";
import {
  classifyCollectionError,
  computeRetryDelayMs,
  isAmazonBlockError,
  isAmazonThrottleError,
  isOptionalBestSellerPageEnd,
  isRetryableCategoryError,
  isRobotCheckGatePassed
} from "./retry.js";
import { buildBestSellerPageUrl } from "./urls.js";

const sharedBestSellerDetailCache = new Map<string, BestSellerDetailCacheValue>();

function hasConfiguredProxies(): boolean {
  const diag = ProxyPool.getInstance().getDiagnostics();
  return diag.configuredStaticProxies > 0 || diag.dynamicApiConfigured;
}

export class PlaywrightAmazonBestSellerCollector {
  // Shared across instances: reruns on the same day/location reuse detail reads.
  private readonly detailCache = sharedBestSellerDetailCache;

  async collect(category: CategoryMonitor, date: string, options: AbortableCollectOptions = {}): Promise<CollectedBestSellerPage[]> {
    const label = `Category "${category.name}"`;
    if (!canStartFirstListPage(options, label)) return [];
    const pacer = sharedCategoryRequestPacer();
    let lease = await acquireAmazonBrowser();
    let context: BrowserContext | undefined;
    let page: Page | undefined;

    try {
      if (!canStartFirstListPage(options, label)) return [];
      const openSession = async (): Promise<{
        context: BrowserContext;
        page: Page;
        detailCacheScope: "verified" | "unverified";
      }> => {
        const nextContext = await createBestSellerContext(lease.browser, category.marketplace, options.signal);
        const nextScope = hasVerifiedDeliveryZip(nextContext, deliveryZipTarget(category.marketplace))
          ? "verified"
          : "unverified";
        const nextPage = await nextContext.newPage();
        await installCategoryResourceBlocker(nextPage);
        return { context: nextContext, page: nextPage, detailCacheScope: nextScope };
      };

      const initialSession = await openSession();
      context = initialSession.context;
      page = initialSession.page;
      let detailCacheScope = initialSession.detailCacheScope;
      const detailCacheVariant = defaultZipCode(undefined, category.marketplace);
      if (!canStartFirstListPage(options, label)) return [];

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
            await pacer.waitForSlot(options.signal);
            const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: navigationTimeout });
            await assertResponseNotThrottled(
              response ?? null,
              `"${category.name}" page ${pageNo}`,
              "Category",
              () => saveCategoryCollectorScreenshot(page!, category, pageNo, date, "blocked")
            );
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
            // Amazon serves 30-card layouts on many Best Sellers categories even when
            // `bestSellerPageSize()` is configured to 50. Avoid retrying valid 30-card
            // layouts or optional tail pages, while still retrying genuinely truncated renders.
            const shortPageThreshold = pageNo > requiredPageCount ? 1 : Math.min(expectedOnPage, 30);
            if (newInRange.length < shortPageThreshold && attempt < categoryRetryCount()) {
              throw new Error(
                `Amazon Best Sellers short page for "${category.name}" page ${pageNo}: expected ${expectedOnPage}, collected ${newInRange.length}.`
              );
            }
            loadedUrl = page.url();
            pacer.recordSuccess();
            break;
          } catch (error) {
            if (isOptionalBestSellerPageEnd(error, pageNo, requiredPageCount, collected)) {
              reachedOptionalEnd = true;
              break;
            }
            const classified = classifyCollectionError(error);
            if (
              isAmazonBlockError(error) ||
              isAmazonThrottleError(error) ||
              isMarketplaceRedirectError(error) ||
              error instanceof AmazonSignInWallError
            ) {
              pacer.noteBlock(classified.retryAfterMs);
            }
            if (
              isAmazonBlockError(error) ||
              isAmazonThrottleError(error) ||
              isMarketplaceRedirectError(error) ||
              classified.category === "network" ||
              classified.category === "proxy_exhausted" ||
              error instanceof AmazonSignInWallError
            ) {
              reportBrowserProxyFailure(lease.browser);
            }
            const canRetryRedirect = hasConfiguredProxies() && isMarketplaceRedirectError(error);
            const retryable = isRetryableCategoryError(error) || canRetryRedirect;
            if (attempt >= categoryRetryCount() || !retryable || !hasCollectionBudget(options.deadlineAt, LIST_PAGE_BUDGET_MS)) {
              throw error;
            }
            retryCount += 1;
            const gatePassed = isRobotCheckGatePassed(classified.message);
            await page.close().catch(() => undefined);
            page = undefined;
            if (!gatePassed) {
              const retryDelay = computeRetryDelayMs({
                baseDelayMs: searchRetryDelayMs(),
                attempt,
                jitterRatio: retryJitterRatio(),
                retryAfterMs: classified.retryAfterMs
              });
              await abortableDelay(retryDelay, options.signal);
            }
            const shouldRotateSession =
              classified.category === "network" ||
              classified.category === "redirect" ||
              classified.category === "throttled";
            if (shouldRotateSession) {
              await closeAmazonContext(context);
              context = undefined;
              lease.release();
              lease = await acquireAmazonBrowser();
              const rotated = await openSession();
              context = rotated.context;
              page = rotated.page;
              detailCacheScope = rotated.detailCacheScope;
            } else {
              page = await context.newPage();
              await installCategoryResourceBlocker(page);
            }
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
          const delayMs = jitteredDelayMs(pageDelayMs(), retryJitterRatio());
          await abortableWait(page.waitForTimeout(delayMs).catch(() => undefined), options.signal);
        }
      }

      const detailStartedAt = Date.now();
      const detailOptions = {
        ...options,
        detailBreaker,
        detailCacheScope,
        detailCacheVariant,
        detailCacheOrgId: category.orgId
      };
      try {
        for (const collectedPage of pages) {
          throwIfAborted(options.signal);
          collectedPage.products = await collectMissingBestSellerDetails(
            context,
            category,
            collectedPage.products,
            collectedPage.pageNo,
            date,
            this.detailCache,
            detailOptions
          );
        }
      } catch (error) {
        const classified = classifyCollectionError(error);
        if (isAmazonBlockError(error) || isAmazonThrottleError(error)) {
          pacer.noteBlock(classified.retryAfterMs);
        }
        if (
          isAmazonBlockError(error) ||
          isAmazonThrottleError(error) ||
          isMarketplaceRedirectError(error) ||
          classified.category === "proxy_exhausted"
        ) {
          reportBrowserProxyFailure(lease.browser);
        }
        throw error;
      }
      await recoverMissingCriticalMetricsInFreshContext(
        category,
        pages,
        date,
        lease.browser,
        detailOptions,
        this.detailCache
      );
      detailMs += Date.now() - detailStartedAt;
      const detailCount = pages.reduce(
        (sum, pageItem) => sum + pageItem.products.filter((product) => Boolean(product.detailCollectedAt)).length,
        0
      );
      if (pages.length > 0) {
        reportBrowserProxySuccess(lease.browser);
      }
      console.log(
        `[Collector] Category "${category.name}" done in ${formatDuration(Date.now() - startedAt)}: ` +
          `${pages.length} pages, ${cardCount} cards, ${detailCount} detail reads ` +
          `(list ${formatDuration(listMs)}, detail ${formatDuration(detailMs)})`
      );

      options.onPhaseStats?.({
        pageCount: pages.length,
        cardCount,
        detailCount,
        listMs,
        detailMs,
        detailBreakerTripped: detailBreaker.isTripped,
        zipVerified: detailCacheScope === "verified",
        proxyUsed: getBrowserProxyUrl(lease.browser)
      });
      return pages;
    } finally {
      await page?.close().catch(() => undefined);
      await closeAmazonContext(context);
      lease.release();
    }
  }
}
