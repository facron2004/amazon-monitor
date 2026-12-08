import { MarketplaceRedirectError } from "./marketplace-fidelity.js";
import {
  AmazonSignInWallError,
  AmazonThrottleError,
  isAmazonMissingPageText,
  isAmazonTemporaryErrorText
} from "./page-guards.js";

export type CollectionErrorCategory =
  | "blocked"
  | "throttled"
  | "signin"
  | "redirect"
  | "proxy_exhausted"
  | "network"
  | "timeout"
  | "not_found"
  | "transient"
  | "unknown";

export interface ClassifiedCollectionError {
  category: CollectionErrorCategory;
  retryable: boolean;
  httpStatus?: number;
  retryAfterMs?: number;
  message: string;
}

export interface RetryDelayOptions {
  baseDelayMs: number;
  attempt: number;
  jitterRatio?: number;
  maxDelayMs?: number;
  retryAfterMs?: number;
  random?: () => number;
}

const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;
const DEFAULT_MAX_RETRY_AFTER_MS = 300_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function extractHttpStatus(error: unknown, message: string): number | undefined {
  if (error instanceof AmazonThrottleError) {
    return error.httpStatus;
  }
  const match = /\b(?:HTTP|status)\s*(403|404|429|500|502|503|504)\b/i.exec(message);
  return match ? Number(match[1]) : undefined;
}

function isSignInWallError(error: unknown, message: string): boolean {
  if (error instanceof AmazonSignInWallError || (error instanceof Error && error.name === "AmazonSignInWallError")) {
    return true;
  }
  return /to sign-in wall/i.test(message) || /\/ap\/signin(?:[/?#]|$)/i.test(message);
}

function isProxyPoolExhaustedError(error: unknown, message: string): boolean {
  if (error instanceof Error && error.name === "ProxyPoolExhaustedError") {
    return true;
  }
  return /proxy pool exhausted/i.test(message);
}

function isMarketplaceRedirect(error: unknown, message: string): boolean {
  if (error instanceof MarketplaceRedirectError || (error instanceof Error && error.name === "MarketplaceRedirectError")) {
    return true;
  }
  return /Amazon redirected .* from .* to /i.test(message);
}

/**
 * Raised by the page guard right after the interactive "Check the box to
 * continue" gate was passed. The clearance cookie is set but the submit landed
 * on the storefront home, so exactly one re-navigation of the requested URL is
 * both safe and likely to succeed. Never treat it as a block: the gate is gone.
 */
export function isRobotCheckGatePassed(message: string): boolean {
  return /robot-check gate passed/i.test(message);
}

/** Matches Amazon CAPTCHA, soft-block, and HTTP 403 WAF block errors across surfaces. */
export function isAmazonBlockError(error: unknown): boolean {
  const message = errorMessage(error);
  if (isRobotCheckGatePassed(message)) {
    return false;
  }
  return (
    /Amazon blocked (?:search |category |review |detail )?collection/i.test(message) ||
    /\bHTTP\s*403\b/i.test(message)
  );
}

/** Matches HTTP 429/503 throttling errors across surfaces. */
export function isAmazonThrottleError(error: unknown): boolean {
  if (error instanceof AmazonThrottleError || (error instanceof Error && error.name === "AmazonThrottleError")) {
    return true;
  }
  const message = errorMessage(error);
  return (
    /Amazon throttled (?:search |category |review |detail )?collection/i.test(message) ||
    /\bHTTP\s*(?:429|503)\b/i.test(message)
  );
}

/** Classify a collection failure into a canonical operational category. */
export function classifyCollectionError(error: unknown): ClassifiedCollectionError {
  const message = errorMessage(error);
  const httpStatus = extractHttpStatus(error, message);
  const retryAfterMs = error instanceof AmazonThrottleError ? error.retryAfterMs : undefined;

  if (isAmazonThrottleError(error)) {
    return { category: "throttled", retryable: true, httpStatus, retryAfterMs, message };
  }
  if (isAmazonBlockError(error)) {
    return { category: "blocked", retryable: true, httpStatus, message };
  }
  if (isSignInWallError(error, message)) {
    return { category: "signin", retryable: false, httpStatus, message };
  }
  if (isProxyPoolExhaustedError(error, message)) {
    return { category: "proxy_exhausted", retryable: true, httpStatus, message };
  }
  if (isMarketplaceRedirect(error, message)) {
    return { category: "redirect", retryable: false, httpStatus, message };
  }
  if (/missing page for (?:search |category |review |detail )?/i.test(message) || isAmazonMissingPageText(message)) {
    return { category: "not_found", retryable: false, httpStatus, message };
  }
  if (isRetryableAmazonNetworkError(message)) {
    return { category: "network", retryable: true, httpStatus, message };
  }
  if (
    /page\.goto:\s*Timeout/i.test(message) ||
    /Timeout .*exceeded/i.test(message) ||
    /Timeout waiting for/i.test(message) ||
    /no-(?:search|bestseller|review)-cards/i.test(message)
  ) {
    return { category: "timeout", retryable: true, httpStatus, message };
  }
  if (
    isRobotCheckGatePassed(message) ||
    /temporary error page/i.test(message) ||
    /Something went wrong/i.test(message) ||
    isAmazonTemporaryErrorText(message) ||
    /Best Sellers short page/i.test(message) ||
    /zero (?:new )?product cards/i.test(message)
  ) {
    return { category: "transient", retryable: true, httpStatus, message };
  }
  return { category: "unknown", retryable: false, httpStatus, message };
}

/**
 * Exponential backoff with symmetric jitter, honoring an explicit Retry-After
 * hint when larger than the computed backoff.
 */
export function computeRetryDelayMs(options: RetryDelayOptions): number {
  const random = options.random ?? Math.random;
  const maxDelay = options.maxDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
  const base = Math.max(0, options.baseDelayMs);
  const exponent = Math.max(0, Math.floor(options.attempt) - 1);
  const backoff = Math.min(maxDelay, base * 2 ** exponent);
  const ratio = Math.min(1, Math.max(0, options.jitterRatio ?? 0.2));
  const jittered = Math.round(backoff * (1 - ratio + random() * 2 * ratio));
  if (options.retryAfterMs !== undefined && Number.isFinite(options.retryAfterMs) && options.retryAfterMs > 0) {
    const cap = options.maxDelayMs !== undefined ? maxDelay : Math.max(maxDelay, DEFAULT_MAX_RETRY_AFTER_MS);
    return Math.max(jittered, Math.min(cap, Math.round(options.retryAfterMs)));
  }
  return Math.max(0, jittered);
}

export function isRetryableSearchError(error: unknown): boolean {
  if (isAmazonBlockError(error)) {
    return false;
  }
  const message = errorMessage(error);
  if (isSignInWallError(error, message)) {
    return false;
  }
  return (
    isRetryableAmazonNetworkError(message) ||
    isRobotCheckGatePassed(message) ||
    isAmazonThrottleError(error) ||
    /temporary error page/i.test(message) ||
    /Something went wrong/i.test(message) ||
    isAmazonTemporaryErrorText(message) ||
    /no-search-cards/i.test(message) ||
    /Timeout .*s-search-result/i.test(message) ||
    /Timeout .*exceeded/i.test(message) ||
    /page\.goto:\s*Timeout/i.test(message) ||
    /zero product cards/i.test(message)
  );
}

export function isRetryableCategoryError(error: unknown): boolean {
  if (isAmazonBlockError(error)) {
    return false;
  }
  const message = errorMessage(error);
  if (isSignInWallError(error, message)) {
    return false;
  }
  return (
    isRetryableAmazonNetworkError(message) ||
    isRobotCheckGatePassed(message) ||
    isAmazonThrottleError(error) ||
    /temporary error page/i.test(message) ||
    /Something went wrong/i.test(message) ||
    isAmazonTemporaryErrorText(message) ||
    /no-bestseller-cards/i.test(message) ||
    /Best Sellers short page/i.test(message) ||
    /Best Sellers returned zero (?:new )?product cards/i.test(message) ||
    /Timeout .*product-card/i.test(message) ||
    /Timeout .*gridItemRoot/i.test(message) ||
    /Timeout .*exceeded/i.test(message) ||
    /page\.goto:\s*Timeout/i.test(message)
  );
}

/**
 * A review-page block raised by the page guard. Matches the canonical error
 * message from assertReviewPageNotBlocked / checkPageBlocked so the collector
 * can slow the shared pacer down and the pipeline can apply cooldown + breaker.
 */
export function isAmazonReviewBlockError(error: unknown): boolean {
  const message = errorMessage(error);
  return /Amazon blocked review collection/i.test(message);
}

/**
 * Review-page errors worth an in-collector retry. Blocked (CAPTCHA/403), sign-in
 * walls, and HTTP 429 rate limits deliberately do NOT match: they propagate
 * immediately so the pipeline cooldown + circuit breaker can take over instead
 * of hammering the page.
 */
export function isRetryableReviewError(error: unknown): boolean {
  if (isAmazonBlockError(error)) {
    return false;
  }
  const message = errorMessage(error);
  if (isSignInWallError(error, message)) {
    return false;
  }
  if (isAmazonThrottleError(error)) {
    const status = extractHttpStatus(error, message);
    return status === 503;
  }
  return (
    isRetryableAmazonNetworkError(message) ||
    isRobotCheckGatePassed(message) ||
    /temporary error page/i.test(message) ||
    /Something went wrong/i.test(message) ||
    isAmazonTemporaryErrorText(message) ||
    /no-review-cards/i.test(message) ||
    /Timeout .*review/i.test(message) ||
    /Timeout .*exceeded/i.test(message) ||
    /page\.goto:\s*Timeout/i.test(message)
  );
}

export function isOptionalBestSellerPageEnd(error: unknown, pageNo: number, requiredPageCount: number, collected: number): boolean {
  if (pageNo <= requiredPageCount || collected <= 0) {
    return false;
  }

  const message = errorMessage(error);
  return /missing page for (?:category|search|review|detail)/i.test(message) || isAmazonMissingPageText(message);
}

export function isRetryableAmazonNetworkError(message: string): boolean {
  return (
    /net::ERR_CONNECTION_(?:CLOSED|RESET|ABORTED|TIMED_OUT)/i.test(message) ||
    /net::ERR_(?:TIMED_OUT|INTERNET_DISCONNECTED|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|HTTP2_PROTOCOL_ERROR|EMPTY_RESPONSE|NAME_NOT_RESOLVED|SSL_PROTOCOL_ERROR)/i.test(message) ||
    /Client network socket disconnected/i.test(message) ||
    /socket hang up/i.test(message) ||
    /ECONNRESET|ETIMEDOUT/i.test(message)
  );
}
