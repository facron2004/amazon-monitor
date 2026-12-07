import type { Browser, Page, BrowserContext } from "playwright";
import type { CollectedReview } from "@amazon-monitor/shared";
import { abortableDelay, abortableWait, throwIfAborted, type AbortableCollectOptions } from "./abort.js";
import { installResourceBlocker, acquireAmazonBrowser, waitForNetworkIdleIfEnabled } from "./browser.js";
import type { BrowserLease } from "./browser-lease.js";
import {
  acceptLanguage,
  normalizeLocale,
  normalizeMarketplaceHost,
  reviewCriticalNegativeThreshold,
  reviewTopStarPages,
  reviewTopStarPositiveShareThreshold,
  reviewCriticalPages,
  reviewMaxPages,
  reviewPageDelayMs,
  reviewRetryCount,
  reviewRetryDelayMs,
  reviewRetryJitterRatio,
  reviewTimeoutMs,
  reviewTopPassPages,
  reviewTopPassSampleThreshold
} from "./config.js";
import { closeAmazonContext, createAmazonContext } from "./context.js";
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
  /** Set false to skip the supplementary critical-reviews pass entirely. */
  criticalPass?: boolean;
  /** Set false to skip the helpful-sorted pass for sparse review lists. */
  topPass?: boolean;
  /** Set false to skip the five-star supplement when recent reviews skew negative. */
  topStarPass?: boolean;
}

export interface CollectedReviewPage {
  pageNo: number;
  reviews: CollectedReview[];
  url: string;
  /** True when the product has no reviews (redirected to the detail page or an empty reviews section). */
  zeroReviewPage: boolean;
  /** Set for a supplementary pass that asks Amazon for a specific star bucket. */
  filterByStar?: "critical" | "five_star";
  /** Set for the supplementary pass that asks Amazon for the most helpful reviews. */
  sortBy?: "helpful";
}

export interface AmazonReviewCollector {
  collect(target: ReviewCollectTarget, date: string, options?: AbortableCollectOptions): Promise<CollectedReviewPage[]>;
}

interface ReviewContextInput {
  locale: string;
  acceptLanguage: string;
  marketplace: string;
}

/** Dependencies for one review-collection browser session (injectable for tests). */
export interface ReviewBrowserDeps {
  acquireBrowser(): Promise<BrowserLease>;
  createContext(browser: Browser, input: ReviewContextInput, signal?: AbortSignal): Promise<BrowserContext>;
}

const defaultBrowserDeps: ReviewBrowserDeps = {
  acquireBrowser: acquireAmazonBrowser,
  createContext: (browser, input, signal) => createAmazonContext(browser, { ...input, signal })
};

/**
 * Acquire a (possibly shared) browser, create the per-target context and always
 * hand the browser back.
 *
 * The review collector used to launch and close its own Chromium per target; it
 * now borrows from the same warm pool as the search/category collectors, so each
 * product/competitor does not pay a ~1s launch. The context is still per target
 * (locale and marketplace isolation), and it is closed before the lease is
 * released so a warm browser never accumulates dead contexts.
 */
export async function withReviewBrowser<T>(
  deps: ReviewBrowserDeps,
  input: ReviewContextInput,
  options: AbortableCollectOptions,
  work: (context: BrowserContext) => Promise<T>
): Promise<T> {
  const { signal } = options;
  throwIfAborted(signal);
  const lease = await deps.acquireBrowser();
  let context: BrowserContext | undefined;
  const abortContext = () => { void closeAmazonContext(context); };
  signal?.addEventListener("abort", abortContext, { once: true });
  try {
    throwIfAborted(signal);
    context = await deps.createContext(lease.browser, input, signal);
    throwIfAborted(signal);
    const result = await work(context);
    throwIfAborted(signal);
    return result;
  } catch (error) {
    throwIfAborted(signal);
    throw error;
  } finally {
    signal?.removeEventListener("abort", abortContext);
    await closeAmazonContext(context);
    lease.release();
  }
}

/**
 * Collects the most recent Amazon product reviews for one ASIN through the
 * public product-reviews list page.
 *
 * 风控设计：所有导航都经过共享 ReviewRequestPacer（进程级最小间隔 + 随机抖动）；
 * 封锁（CAPTCHA）错误不重试、立即上抛，交给 pipeline 的逐产品冷却与熔断器处理；
 * 采集默认只取最近一页（最新 ~10 条），翻页需要显式配置。
 *
 * 负面口碑补充：最近评论里差评太少时（默认 < 3 条），额外请求一页
 * `filterByStar=critical` 的差评列表（可通过 AMAZON_REVIEW_CRITICAL_PAGES=0 关闭）。
 * 该补充页失败（非封锁类错误）不会让整次采集失败，只是放弃补采差评。
 */
export class PlaywrightAmazonReviewCollector implements AmazonReviewCollector {
  public async collect(
    target: ReviewCollectTarget,
    date: string,
    options: AbortableCollectOptions = {}
  ): Promise<CollectedReviewPage[]> {
    const language = reviewLanguageFor(target.marketplace);
    return withReviewBrowser(
      defaultBrowserDeps,
      { locale: normalizeLocale(language), acceptLanguage: acceptLanguage(language), marketplace: target.marketplace },
      options,
      (context) => this.collectFromContext(context, target, date, options)
    );
  }

  private async collectFromContext(
    context: BrowserContext,
    target: ReviewCollectTarget,
    date: string,
    options: AbortableCollectOptions
  ): Promise<CollectedReviewPage[]> {
    const pacer = sharedReviewRequestPacer();
    const pageCount = Math.max(1, target.maxPages ?? reviewMaxPages());
    const pages: CollectedReviewPage[] = [];
    let page = await context.newPage();
    await installResourceBlocker(page);

    const fetchPages = async (
      startPageNo: number,
      count: number,
      filterByStar?: "critical" | "five_star",
      sortBy?: "helpful"
    ): Promise<void> => {
      for (let index = 0; index < count; index += 1) {
        const pageNo = startPageNo + index;
        const url = buildReviewPageUrl(
          target.marketplace,
          target.asin,
          pageNo,
          filterByStar ? { filterByStar } : sortBy ? { sortBy } : undefined
        );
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
            collected = await readReviewPage(page, pageNo, target.asin, date);
            if (filterByStar) collected = { ...collected, filterByStar };
            if (sortBy) collected = { ...collected, sortBy };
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
        if (index + 1 < count && !looksLikeFullPage) return;
        if (index + 1 < count) {
          await abortableWait(page.waitForTimeout(reviewPageDelayMs()), options.signal);
        }
      }
    };

    await fetchPages(1, pageCount);

    const criticalPages = reviewCriticalPages();
    if (
      target.criticalPass !== false
      && criticalPages > 0
      && shouldCollectCriticalPass({ pages, threshold: reviewCriticalNegativeThreshold(), maxPages: criticalPages })
    ) {
      try {
        await abortableWait(page.waitForTimeout(reviewPageDelayMs()), options.signal);
        await fetchPages(pageCount + 1, criticalPages, "critical");
      } catch (error) {
        // A block must still abort the whole run (handled by the pipeline cooldown
        // and circuit breaker); any other failure only loses the supplement.
        if (isAmazonReviewBlockError(error)) throw error;
        console.warn(
          `[Collector] Critical-review supplement failed for ASIN ${target.asin}: ${firstErrorLine(error)}`
        );
      }
    }

    const topPages = reviewTopPassPages();
    if (
      target.topPass !== false
      && topPages > 0
      && shouldCollectTopPass({ pages, threshold: reviewTopPassSampleThreshold(), maxPages: topPages })
    ) {
      try {
        await abortableWait(page.waitForTimeout(reviewPageDelayMs()), options.signal);
        const criticalCollected = pages.filter((entry) => entry.filterByStar === "critical").length;
        await fetchPages(pageCount + criticalCollected + 1, topPages, undefined, "helpful");
      } catch (error) {
        if (isAmazonReviewBlockError(error)) throw error;
        console.warn(
          `[Collector] Helpful-review supplement failed for ASIN ${target.asin}: ${firstErrorLine(error)}`
        );
      }
    }

    const topStarPages = reviewTopStarPages();
    if (
      target.topStarPass !== false
      && topStarPages > 0
      && shouldCollectTopStarPass({
        pages,
        threshold: reviewTopStarPositiveShareThreshold(),
        minSample: REVIEW_TOP_STAR_MIN_SAMPLE
      })
    ) {
      try {
        await abortableWait(page.waitForTimeout(reviewPageDelayMs()), options.signal);
        const supplements = pages.filter(
          (entry) => entry.filterByStar === "critical" || entry.filterByStar === "five_star"
        ).length;
        const helpfulCollected = pages.filter((entry) => entry.sortBy === "helpful").length;
        await fetchPages(pageCount + supplements + helpfulCollected + 1, topStarPages, "five_star");
      } catch (error) {
        // Blocks abort the run as usual; other failures only lose the supplement.
        if (isAmazonReviewBlockError(error)) throw error;
        console.warn(
          `[Collector] Top-star review supplement failed for ASIN ${target.asin}: ${firstErrorLine(error)}`
        );
      }
    }

    return pages;
  }
}


/**
 * Whether the recent list is sparse enough to justify one extra pass sorted by
 * "most helpful" — for new or low-volume products the recent page can hold fewer
 * reviews than buyers see at the top of the product page.
 */
export function shouldCollectTopPass(input: {
  pages: readonly CollectedReviewPage[];
  threshold: number;
  maxPages: number;
}): boolean {
  if (input.maxPages <= 0) return false;
  const collected = input.pages.reduce((sum, page) => sum + page.reviews.length, 0);
  return collected < Math.max(0, input.threshold);
}

/** Minimum rated reviews before the five-star supplement judges the sample. */
export const REVIEW_TOP_STAR_MIN_SAMPLE = 5;

/**
 * Whether the recent sample skews negative enough to justify a five-star pass.
 *
 * The recent list is sorted by recency, so a low positive share usually means a
 * recent quality dip or a review-bombing episode. Sampling the positive bucket
 * keeps the VOC dataset from becoming one-sided without touching the main pass.
 */
export function shouldCollectTopStarPass(input: {
  pages: CollectedReviewPage[];
  threshold?: number;
  minSample?: number;
}): boolean {
  const threshold = input.threshold ?? 60;
  const minSample = input.minSample ?? REVIEW_TOP_STAR_MIN_SAMPLE;
  const ratings = input.pages
    .flatMap((page) => page.reviews)
    .map((review) => review.rating)
    .filter((rating) => Number.isFinite(rating) && rating >= 1 && rating <= 5);
  if (ratings.length < minSample) return false;
  const positive = ratings.filter((rating) => rating >= 4).length;
  const positiveShare = (positive / ratings.length) * 100;
  return positiveShare < threshold;
}

/** Whether the collected pages are light enough on negatives to justify a critical pass. */
export function shouldCollectCriticalPass(input: {
  pages: readonly CollectedReviewPage[];
  threshold: number;
  maxPages: number;
}): boolean {
  if (input.maxPages <= 0) return false;
  const negativeCount = input.pages
    .flatMap((page) => page.reviews)
    .filter((review) => review.rating > 0 && review.rating <= 2).length;
  return negativeCount < Math.max(0, input.threshold);
}

/**
 * The critical pass can repeat reviews already seen in the recent list (and a
 * review id is not always present), so drop duplicates before they inflate the
 * stored/sample counts.
 */
export function dedupeCollectedReviews(reviews: readonly CollectedReview[]): CollectedReview[] {
  const seen = new Set<string>();
  const unique: CollectedReview[] = [];
  for (const review of reviews) {
    const key = review.externalReviewId
      || `${review.rating}|${review.reviewDate ?? ""}|${review.title}|${review.body}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(review);
  }
  return unique;
}

const NO_REVIEWS_TEXT = /no reviews yet|no customer reviews yet|there are no reviews|keine bewertungen|aucune évaluation|まだ評価がありません|評価はまだありません|レビューはまだありません/i;

async function readReviewPage(page: Page, pageNo: number, asin: string, date: string): Promise<CollectedReviewPage> {
  const loadedUrl = page.url();
  // Zero-review products redirect /product-reviews/{asin} to the detail page.
  const redirectedToDetail = !loadedUrl.includes("/product-reviews/") && /\/dp\/[A-Z0-9]{10}/i.test(loadedUrl);

  const firstCard = page.locator(REVIEW_CARD_SELECTOR).first();
  // Reuse the guard's body text and check card visibility during the same round of page reads.
  const [bodyText, cardVisible] = await Promise.all([
    assertReviewPageNotBlocked(page, asin, pageNo, date),
    redirectedToDetail ? false : firstCard.isVisible().catch(() => false)
  ]);
  if (redirectedToDetail) return { pageNo, reviews: [], url: loadedUrl, zeroReviewPage: true };

  let explicitZeroReview = NO_REVIEWS_TEXT.test(bodyText);
  const waitForContent = !explicitZeroReview && !cardVisible;
  if (waitForContent) {
    // Both review cards and the empty state can arrive after the first render.
    const ready = firstCard.or(page.getByText(NO_REVIEWS_TEXT)).filter({ visible: true }).first();
    await ready.waitFor({ timeout: reviewTimeoutMs() }).catch(async () => {
      const screenshot = await saveReviewCollectorScreenshot(page, asin, pageNo, date, "no-review-cards");
      throw new Error(`Timeout waiting for review cards (no-review-cards). Screenshot: ${screenshot}`);
    });
  }

  const raw = await page.evaluate(extractRawReviewCards);
  const reviews = raw
    .map((card) => mapRawReviewCard(card))
    .filter((review): review is CollectedReview => review !== null);
  if (waitForContent && reviews.length === 0) {
    explicitZeroReview = NO_REVIEWS_TEXT.test(await assertReviewPageNotBlocked(page, asin, pageNo, date));
  }
  return {
    pageNo,
    reviews,
    url: loadedUrl,
    zeroReviewPage: reviews.length === 0 && explicitZeroReview
  };
}

function firstErrorLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0] ?? message;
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

export type { BrowserContext };
