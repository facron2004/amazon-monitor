import type { BrowserContext, Page } from "playwright";
import type { KeywordMonitor, SerpProductInput } from "@amazon-monitor/shared";
import { abortableDelay, abortableWait, type AbortableCollectOptions, throwIfAborted } from "./abort.js";
import {
  acquireAmazonBrowser,
  getBrowserProxyUrl,
  installResourceBlocker,
  reportBrowserProxyFailure,
  reportBrowserProxySuccess,
  waitForNetworkIdleIfEnabled
} from "./browser.js";
import {
  acceptLanguage,
  includeLanguageQuery,
  maxDetailProducts,
  normalizeLocale,
  normalizeMarketplaceHost,
  pageDelayMs,
  retryJitterRatio,
  searchExpectedCards,
  searchRetryCount,
  searchRetryDelayMs,
  searchScrollDelayMs,
  searchScrollPasses,
  searchStablePasses,
  timeoutMs
} from "./config.js";
import { closeAmazonContext, createAmazonContext, deliveryZipTarget, hasVerifiedDeliveryZip } from "./context.js";
import { hasCollectionBudget, boundedTimeoutMs, canStartFirstListPage, LIST_PAGE_BUDGET_MS, SCROLL_PASS_BUDGET_MS } from "./deadline.js";
import { collectPageProductDetailRanks, type DetailRankCacheValue } from "./detail-collector.js";
import { DetailFailureBreaker } from "./detail-failure-breaker.js";
import { assertMarketplaceFidelity, isMarketplaceRedirectError } from "./marketplace-fidelity.js";
import {
  AmazonSignInWallError,
  AmazonThrottleError,
  assertNotBlocked,
  assertResponseNotThrottled,
  saveCollectorScreenshot,
  waitForContentOrChallenge
} from "./page-guards.js";
import { SEARCH_CARD_SELECTOR, extractSearchCards, extractSearchResultMeta, probeSearchCards, type SearchResultMeta } from "./parsers/search-card-parser.js";
import { ProxyPool } from "./proxy-pool.js";
import { formatDuration } from "../log.js";
import { jitteredDelayMs, sharedSearchRequestPacer, type RequestPacer } from "./request-pacer.js";
import {
  classifyCollectionError,
  computeRetryDelayMs,
  isAmazonBlockError,
  isAmazonThrottleError,
  isRetryableSearchError,
  isRobotCheckGatePassed
} from "./retry.js";
import type { AmazonSearchCollector, CollectedSearchPage } from "./types.js";
import { buildSearchUrl } from "./urls.js";

// Shared across collector instances: reruns and sibling keywords on the same day
// and delivery scope reuse detail reads instead of reloading every page.
const sharedDetailRankCache = new Map<string, DetailRankCacheValue>();

function hasConfiguredProxies(): boolean {
  const diag = ProxyPool.getInstance().getDiagnostics();
  return diag.configuredStaticProxies > 0 || diag.dynamicApiConfigured;
}

export class PlaywrightAmazonSearchCollector implements AmazonSearchCollector {
  private readonly detailRankCache = sharedDetailRankCache;

  async collect(keyword: KeywordMonitor, date: string, options: AbortableCollectOptions = {}): Promise<CollectedSearchPage[]> {
    const label = `Keyword "${keyword.keyword}"`;
    if (!canStartFirstListPage(options, label)) return [];
    const pacer = sharedSearchRequestPacer();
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
        const nextContext = await createAmazonContext(lease.browser, {
          locale: normalizeLocale(keyword.language),
          acceptLanguage: acceptLanguage(keyword.language),
          marketplace: keyword.marketplace,
          zipCode: keyword.zipCode,
          signal: options.signal
        });
        const nextScope = hasVerifiedDeliveryZip(nextContext, deliveryZipTarget(keyword.marketplace, keyword.zipCode))
          ? "verified"
          : "unverified";
        const nextPage = await nextContext.newPage();
        await installResourceBlocker(nextPage);
        return { context: nextContext, page: nextPage, detailCacheScope: nextScope };
      };

      const initialSession = await openSession();
      context = initialSession.context;
      page = initialSession.page;
      let detailCacheScope = initialSession.detailCacheScope;

      if (!canStartFirstListPage(options, label)) return [];
      // Share the cross-job detail cache even when the delivery ZIP could not be
      // verified: the cache key carries the delivery scope, so values read under
      // Amazon's own location are reused by other unverified jobs only.
      const detailRankCache = this.detailRankCache;

      const pages: CollectedSearchPage[] = [];
      // One breaker per job: detail pages are the expensive half of the run, so a
      // throttled streak stops enrichment instead of eating the whole time budget.
      const detailBreaker = new DetailFailureBreaker();
      // Phase timing for the job summary: SERP work vs detail-page work is the
      // split an operator needs to tune page depth and detail coverage.
      const startedAt = Date.now();
      let listMs = 0;
      let detailMs = 0;
      let cardCount = 0;
      let detailCount = 0;
      const pageCount = Math.max(1, keyword.crawlPages);
      for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
        throwIfAborted(options.signal);
        if (!hasCollectionBudget(options.deadlineAt, LIST_PAGE_BUDGET_MS)) {
          // Out of budget: hand back the pages we already have so the pipeline
          // can still store a partial snapshot instead of losing the whole job.
          console.warn(
            `[Collector] Keyword "${keyword.keyword}" stopped after ${pages.length}/${pageCount} page(s): job time budget exhausted.`
          );
          break;
        }
        const url = buildSearchUrl(keyword, pageNo);
        const listStartedAt = Date.now();
        let products: SerpProductInput[] = [];
        let pageMeta: SearchResultMeta | null = null;
        let loadedUrl = url;
        let lastErrorWasRobotGatePassed = false;
        for (let attempt = 1; attempt <= searchRetryCount(); attempt += 1) {
          try {
            throwIfAborted(options.signal);
            // Never let one slow page sit on the full configured timeout when the job
            // is already near its deadline.
            const navigationTimeout = boundedTimeoutMs(options.deadlineAt, timeoutMs());
            if (attempt > 1 && !lastErrorWasRobotGatePassed) {
              await loadSearchViaHomePage(page, keyword, pageNo, url, navigationTimeout, options, date, pacer);
            } else {
              await pacer.waitForSlot(options.signal);
              const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: navigationTimeout });
              await assertResponseNotThrottled(
                response ?? null,
                `"${keyword.keyword}" page ${pageNo}`,
                "Search",
                () => saveCollectorScreenshot(page!, keyword, pageNo, date, "blocked")
              );
            }
            lastErrorWasRobotGatePassed = false;
            await waitForNetworkIdleIfEnabled(page, navigationTimeout);
            await assertMarketplaceFidelity(page, keyword.marketplace, `keyword "${keyword.keyword}" page ${pageNo}`);
            await assertNotBlocked(page, keyword, pageNo, date);
            const ready = await waitForContentOrChallenge(page, SEARCH_CARD_SELECTOR, navigationTimeout);
            if (ready === "challenge" || ready === "timeout") {
              // The gate, sign-in wall, or temporary error can mount after the initial body read.
              await assertNotBlocked(page, keyword, pageNo, date);
            }
            if (ready !== "content") {
              const screenshot = await saveCollectorScreenshot(page, keyword, pageNo, date, "no-search-cards");
              throw new Error(`page.waitForSelector: Timeout ${navigationTimeout}ms exceeded. Screenshot: ${screenshot}`);
            }
            const extracted = await extractSearchCardsWithScroll(page, {
              signal: options.signal,
              deadlineAt: options.deadlineAt,
              assertPageReady: () => assertNotBlocked(page!, keyword, pageNo, date)
            });
            products = extracted.products;
            pageMeta = extracted.meta;

            if (products.length === 0) {
              // A challenge variant we do not recognise still yields zero cards; check
              // again so it is reported as a block (no retry) rather than a retryable
              // "zero cards" timeout.
              await assertNotBlocked(page, keyword, pageNo, date);
              await saveCollectorScreenshot(page, keyword, pageNo, date, "empty");
              throw new Error(`Amazon search returned zero product cards for "${keyword.keyword}" page ${pageNo}.`);
            }
            loadedUrl = page.url();
            pacer.recordSuccess();
            console.log(`[Collector] Keyword "${keyword.keyword}" page ${pageNo}: ${products.length} cards.`);
            break;
          } catch (error) {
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
            const retryable = isRetryableSearchError(error) || canRetryRedirect;
            if (attempt >= searchRetryCount() || !retryable || !hasCollectionBudget(options.deadlineAt, LIST_PAGE_BUDGET_MS)) {
              throw error;
            }
            lastErrorWasRobotGatePassed = isRobotCheckGatePassed(classified.message);
            await page.close().catch(() => undefined);
            page = undefined;
            if (!lastErrorWasRobotGatePassed) {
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
              await installResourceBlocker(page);
            }
          }
        }

        listMs += Date.now() - listStartedAt;
        cardCount += products.length;
        const detailStartedAt = Date.now();
        let detailResult: { products: SerpProductInput[]; collectedCount: number };
        try {
          detailResult = await collectPageProductDetailRanks(
            context,
            keyword,
            products,
            pageNo,
            date,
            Math.min(products.length, maxDetailProducts()),
            detailRankCache,
            { ...options, detailBreaker, detailCacheScope }
          );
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
        detailMs += Date.now() - detailStartedAt;
        detailCount += detailResult.collectedCount;

        pages.push({ pageNo, products: detailResult.products, url: loadedUrl, meta: pageMeta });

        if (pageNo < pageCount) {
          const delayMs = jitteredDelayMs(pageDelayMs(), retryJitterRatio());
          await abortableWait(page.waitForTimeout(delayMs).catch(() => undefined), options.signal);
        }
      }

      if (pages.length > 0) {
        reportBrowserProxySuccess(lease.browser);
      }
      console.log(
        `[Collector] Keyword "${keyword.keyword}" done in ${formatDuration(Date.now() - startedAt)}: ` +
          `${pages.length}/${pageCount} pages, ${cardCount} cards, ${detailCount} details read ` +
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

/**
 * Read every card a SERP page has to offer.
 *
 * Amazon paints the first batch of results into the initial document and appends
 * the rest as the viewport nears the end of the list. A single `page.evaluate`
 * right after the first card appeared therefore captured only that first batch —
 * production data shows 16 stored rows per page where a full page carries 48,
 * i.e. two thirds of the ranked market was invisible to every downstream
 * analysis. Scroll while the card count still grows, watch for a challenge after
 * each pass, and read the final cards once the scroll loop stops.
 */
export interface SearchCardsWithMeta {
  products: SerpProductInput[];
  /** Results header from the page, when it rendered one. */
  meta: SearchResultMeta | null;
}

export async function extractSearchCardsWithScroll(
  page: Page,
  options: AbortableCollectOptions & { assertPageReady?: () => Promise<void> } = {}
): Promise<SearchCardsWithMeta> {
  const products = await page.evaluate(extractSearchCards);
  const expected = searchExpectedCards();
  const maxPasses = searchScrollPasses();
  // The results header states how many cards this layout puts on one page. When
  // the first paint already fills that page (organic cards >= perPage, and
  // perPage is plausible >= 10), there is nothing to lazy-load.
  const meta = await page.evaluate(extractSearchResultMeta).catch(() => null);
  const pageSize = meta && Number.isFinite(meta.perPage) && meta.perPage >= 10 && meta.start >= 1 ? meta.perPage : null;
  const targetCount = pageSize ? Math.min(expected, pageSize) : expected;
  const organicCount = products.filter((product) => !product.isSponsored).length;
  const alreadyFull = pageSize ? organicCount >= targetCount : products.length >= targetCount;
  if (maxPasses <= 0 || alreadyFull) {
    if (pageSize && alreadyFull) {
      console.log(
        `[Collector] SERP page rendered ${organicCount}/${pageSize} organic cards (${meta?.text}); lazy-load scroll skipped.`
      );
    }
    return { products, meta };
  }

  const stableLimit = searchStablePasses();
  let stablePasses = 0;
  let cardCount = products.length;
  let pass = 0;
  for (; pass < maxPasses; pass += 1) {
    throwIfAborted(options.signal);
    if (!hasCollectionBudget(options.deadlineAt, SCROLL_PASS_BUDGET_MS)) {
      // Each pass costs browser round-trips plus the settle delay; stop probing
      // for lazy cards once the job budget is nearly gone.
      break;
    }
    await scrollSearchResults(page, pass);
    await abortableWait(page.waitForTimeout(searchScrollDelayMs()).catch(() => undefined), options.signal);
    await options.assertPageReady?.();
    const lastPass = pass + 1 === maxPasses || !hasCollectionBudget(options.deadlineAt, SCROLL_PASS_BUDGET_MS);
    // Count intermediate batches without reading commercial fields. Parse the final
    // batch in the same browser evaluation that reaches the target or settles.
    const next = lastPass
      ? await page.evaluate(extractSearchCards)
      : await page.evaluate(probeSearchCards, {
        targetCount,
        settledAtOrBelow: stablePasses + 1 >= stableLimit ? cardCount : undefined
      });
    if (typeof next !== "number") return { products: next, meta };
    stablePasses = next > cardCount ? 0 : stablePasses + 1;
    cardCount = next;
  }
  return { products: pass > 0 ? await page.evaluate(extractSearchCards) : products, meta };
}

/**
 * Move the viewport towards the next unseen card.
 *
 * The scroll is expressed as a string so Playwright evaluates it verbatim: the
 * function is serialized, and a transpiled closure would drag module-scope
 * helpers into the page context.
 */
async function scrollSearchResults(page: Page, pass: number): Promise<void> {
  const selectorLiteral = JSON.stringify(SEARCH_CARD_SELECTOR);
  await page
    .evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll(${selectorLiteral}));
      const target = cards[Math.min(cards.length - 1, Math.max(0, ${pass} * 8 + 7))];
      if (target) target.scrollIntoView({ block: 'center', inline: 'nearest' });
      window.scrollBy(0, Math.max(900, Math.floor(window.innerHeight * 0.9)));
    })()`)
    .catch(() => undefined);
  await page.mouse.wheel(0, 1200).catch(() => undefined);
}

/**
 * Retry path: rebuild the search from the home page, which is the shape Amazon
 * serves when a direct SERP request is throttled. Every navigation step uses
 * the shared pacer, HTTP status guard, and remaining deadline budget.
 */
async function loadSearchViaHomePage(
  page: Page,
  keyword: KeywordMonitor,
  pageNo: number,
  targetUrl: string,
  navigationTimeout: number,
  options: AbortableCollectOptions,
  date: string,
  pacer: RequestPacer
): Promise<void> {
  const host = normalizeMarketplaceHost(keyword.marketplace);
  await pacer.waitForSlot(options.signal);
  const homeTimeout = boundedTimeoutMs(options.deadlineAt, navigationTimeout);
  const homeResponse = await page.goto(`https://${host}/`, { waitUntil: "domcontentloaded", timeout: homeTimeout });
  await assertResponseNotThrottled(
    homeResponse ?? null,
    `"${keyword.keyword}" home`,
    "Search",
    () => saveCollectorScreenshot(page, keyword, pageNo, date, "blocked")
  );
  await assertNotBlocked(page, keyword, pageNo, date, homeResponse ?? null);

  const searchTimeout = boundedTimeoutMs(options.deadlineAt, navigationTimeout);
  await page.waitForSelector("#twotabsearchtextbox", { timeout: searchTimeout });
  await page.fill("#twotabsearchtextbox", keyword.keyword);

  await pacer.waitForSlot(options.signal);
  const submitTimeout = boundedTimeoutMs(options.deadlineAt, navigationTimeout);
  const [submitResponse] = await Promise.all([
    page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: submitTimeout }),
    page.click("#nav-search-submit-button")
  ]);
  await assertResponseNotThrottled(
    submitResponse ?? null,
    `"${keyword.keyword}" page 1`,
    "Search",
    () => saveCollectorScreenshot(page, keyword, pageNo, date, "blocked")
  );

  if (pageNo > 1 || (includeLanguageQuery() && Boolean(keyword.language))) {
    await pacer.waitForSlot(options.signal);
    const targetTimeout = boundedTimeoutMs(options.deadlineAt, navigationTimeout);
    const targetResponse = await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: targetTimeout });
    await assertResponseNotThrottled(
      targetResponse ?? null,
      `"${keyword.keyword}" page ${pageNo}`,
      "Search",
      () => saveCollectorScreenshot(page, keyword, pageNo, date, "blocked")
    );
  }
}
