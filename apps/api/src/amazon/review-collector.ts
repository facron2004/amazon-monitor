import type { Page } from "playwright";
import type { CollectedReview } from "@amazon-monitor/shared";
import { abortableDelay, abortableWait, throwIfAborted, type AbortableCollectOptions } from "./abort.js";
import { closeBrowser, installResourceBlocker, launchAmazonBrowser, waitForNetworkIdleIfEnabled } from "./browser.js";
import {
  acceptLanguage,
  normalizeLocale,
  normalizeMarketplaceHost,
  reviewMaxPages,
  reviewPageDelayMs,
  reviewRetryCount,
  reviewRetryDelayMs,
  reviewRetryJitterRatio,
  reviewTimeoutMs
} from "./config.js";
import { createAmazonContext } from "./context.js";
import { assertMarketplaceFidelity } from "./marketplace-fidelity.js";
import { assertReviewPageNotBlocked, saveReviewCollectorScreenshot } from "./page-guards.js";
import { extractRawReviewCards, mapRawReviewCard, REVIEW_CARD_SELECTOR } from "./parsers/review-card-parser.js";
import { sharedReviewRequestPacer } from "./review-rate-limiter.js";
import { isAmazonReviewBlockError, isRetryableReviewError } from "./retry.js";
import { buildReviewPageUrl } from "./urls.js";

export interface ReviewCollectTarget {
  /** Owned product row; omitted when collecting a competitor ASIN. */
  productId?: number;
  asin: string;
  marketplace: string;
  /** Cap of review list pages for this run; defaults to AMAZON_REVIEW_MAX_PAGES. */
  maxPages?: number;
}

export interface CollectedReviewPage {
  pageNo: number;
  reviews: CollectedReview[];
  url: string;
  /** True when the product has no reviews (redirected to the detail page or an empty reviews section). */
  zeroReviewPage: boolean;
}

export interface AmazonReviewCollector {
  collect(target: ReviewCollectTarget, date: string, options?: AbortableCollectOptions): Promise<CollectedReviewPage[]>;
}

/**
 * Collects the most recent Amazon product reviews for one ASIN through the
 * public product-reviews list page.
 *
 * 风控设计：所有导航都经过共享 ReviewRequestPacer（进程级最小间隔 + 随机抖动）；
 * 封锁（CAPTCHA）错误不重试、立即上抛，交给 pipeline 的逐产品冷却与熔断器处理；
 * 采集默认只取最近一页（最新 ~10 条），翻页需要显式配置。
 */
export class PlaywrightAmazonReviewCollector implements AmazonReviewCollector {
  public async collect(
    target: ReviewCollectTarget,
    date: string,
    options: AbortableCollectOptions = {}
  ): Promise<CollectedReviewPage[]> {
    const browser = await launchAmazonBrowser();
    const abortBrowser = () => {
      void closeBrowser(browser);
    };
    options.signal?.addEventListener("abort", abortBrowser, { once: true });

    try {
      throwIfAborted(options.signal);
      const language = reviewLanguageFor(target.marketplace);
      const context = await createAmazonContext(browser, {
        locale: normalizeLocale(language),
        acceptLanguage: acceptLanguage(language),
        marketplace: target.marketplace
      });

      const pacer = sharedReviewRequestPacer();
      const pageCount = Math.max(1, target.maxPages ?? reviewMaxPages());
      const pages: CollectedReviewPage[] = [];
      let page = await context.newPage();
      await installResourceBlocker(page);

      for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
        throwIfAborted(options.signal);
        const url = buildReviewPageUrl(target.marketplace, target.asin, pageNo);
        let collected: CollectedReviewPage | null = null;
        for (let attempt = 1; attempt <= reviewRetryCount(); attempt += 1) {
          try {
            throwIfAborted(options.signal);
            await pacer.waitForSlot(options.signal);
            await page.goto(url, { waitUntil: "domcontentloaded", timeout: reviewTimeoutMs() });
            await waitForNetworkIdleIfEnabled(page, reviewTimeoutMs());
            // Geo-redirected reviews belong to another catalogue; refuse them before
            // they are attributed to an ASIN the monitor never asked about.
            await assertMarketplaceFidelity(page, target.marketplace, `reviews ASIN ${target.asin}`);
            await assertReviewPageNotBlocked(page, target.asin, pageNo, date);
            collected = await readReviewPage(page, pageNo, target.asin, date);
            break;
          } catch (error) {
            // A block is terminal for this run. Slow the shared pacer down so
            // every later navigation in this process keeps a low profile, then
            // propagate immediately — retrying a CAPTCHA would just hammer it.
            // The pipeline cooldown + circuit breaker owns the backoff.
            if (isAmazonReviewBlockError(error)) {
              pacer.noteBlock();
            }
            if (attempt >= reviewRetryCount() || !isRetryableReviewError(error)) {
              throw error;
            }
            await page.close().catch(() => undefined);
            const baseDelay = reviewRetryDelayMs() * attempt;
            const jitterRatio = reviewRetryJitterRatio();
            const retryDelay = Math.round(baseDelay * (1 - jitterRatio + Math.random() * 2 * jitterRatio));
            await abortableDelay(retryDelay, options.signal);
            page = await context.newPage();
            await installResourceBlocker(page);
          }
        }
        if (!collected) {
          throw new Error(`Review collection for ASIN ${target.asin} page ${pageNo} ended without a result.`);
        }
        pages.push(collected);
        // Only keep paginating when the current page looked like a full page —
        // requesting page N+1 of a short list is a waste of risk budget.
        const looksLikeFullPage = collected.reviews.length >= 8 && !collected.zeroReviewPage;
        if (pageNo < pageCount && !looksLikeFullPage) break;
        if (pageNo < pageCount) {
          await abortableWait(page.waitForTimeout(reviewPageDelayMs()), options.signal);
        }
      }

      return pages;
    } finally {
      options.signal?.removeEventListener("abort", abortBrowser);
      await closeBrowser(browser);
    }
  }
}

async function readReviewPage(page: Page, pageNo: number, asin: string, date: string): Promise<CollectedReviewPage> {
  const loadedUrl = page.url();
  // Zero-review products redirect /product-reviews/{asin} to the detail page.
  const redirectedToDetail = !loadedUrl.includes("/product-reviews/") && /\/dp\/[A-Z0-9]{10}/i.test(loadedUrl);

  const explicitZeroReview = redirectedToDetail || await detectZeroReviewState(page);

  if (!explicitZeroReview) {
    await page.waitForSelector(REVIEW_CARD_SELECTOR, { timeout: reviewTimeoutMs() }).catch(async () => {
      const screenshot = await saveReviewCollectorScreenshot(page, asin, pageNo, date, "no-review-cards");
      throw new Error(`Timeout waiting for review cards (no-review-cards). Screenshot: ${screenshot}`);
    });
  }

  const raw = redirectedToDetail ? [] : await page.evaluate(extractRawReviewCards);
  const reviews = raw
    .map((card) => mapRawReviewCard(card))
    .filter((review): review is CollectedReview => review !== null);
  return {
    pageNo,
    reviews,
    url: loadedUrl,
    zeroReviewPage: redirectedToDetail || (reviews.length === 0 && explicitZeroReview)
  };
}

/** Detect the explicit "no reviews yet" state so it is not mistaken for a failure. */
async function detectZeroReviewState(page: Page): Promise<boolean> {
  const bodyText = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
  return /no reviews yet|no customer reviews yet|there are no reviews|keine bewertungen|aucune évaluation|まだ評価がありません|評価はまだありません|レビューはまだありません/i.test(bodyText);
}

function reviewLanguageFor(marketplace: string): string {
  const host = normalizeMarketplaceHost(marketplace).toLowerCase();
  if (host.includes(".co.jp")) return "ja_JP";
  if (host.includes(".de")) return "de_DE";
  if (host.includes(".co.uk")) return "en_GB";
  if (host.includes(".fr")) return "fr_FR";
  if (host.includes(".it")) return "it_IT";
  if (host.includes(".es")) return "es_ES";
  if (host.includes(".com.mx")) return "es_MX";
  if (host.includes(".ca")) return "en_CA";
  if (host === "uk" || host === "gb") return "en_GB";
  if (host === "de") return "de_DE";
  if (host === "jp") return "ja_JP";
  return "en_US";
}
