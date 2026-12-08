import { describe, expect, it } from "vitest";
import { MarketplaceRedirectError } from "./marketplace-fidelity.js";
import { AmazonSignInWallError, AmazonThrottleError } from "./page-guards.js";
import {
  classifyCollectionError,
  computeRetryDelayMs,
  isAmazonBlockError,
  isAmazonReviewBlockError,
  isAmazonThrottleError,
  isRobotCheckGatePassed,
  isRetryableReviewError,
  isRetryableSearchError,
  isRetryableCategoryError,
  isOptionalBestSellerPageEnd,
  isRetryableAmazonNetworkError
} from "./retry.js";

// ---------------------------------------------------------------------------
// isRetryableAmazonNetworkError
// ---------------------------------------------------------------------------
describe("isRetryableAmazonNetworkError", () => {
  it.each([
    "net::ERR_CONNECTION_CLOSED",
    "net::ERR_CONNECTION_RESET",
    "net::ERR_CONNECTION_ABORTED",
    "net::ERR_CONNECTION_TIMED_OUT",
    "net::ERR_TIMED_OUT",
    "net::ERR_INTERNET_DISCONNECTED",
    "net::ERR_PROXY_CONNECTION_FAILED",
    "net::ERR_TUNNEL_CONNECTION_FAILED",
    "net::ERR_HTTP2_PROTOCOL_ERROR",
    "net::ERR_EMPTY_RESPONSE",
    "net::ERR_NAME_NOT_RESOLVED",
    "net::ERR_SSL_PROTOCOL_ERROR"
  ])("matches Chromium net error: %s", (msg) => {
    expect(isRetryableAmazonNetworkError(msg)).toBe(true);
  });

  it("matches net errors case-insensitively", () => {
    expect(isRetryableAmazonNetworkError("net::err_connection_reset")).toBe(true);
    expect(isRetryableAmazonNetworkError("NET::ERR_TIMED_OUT")).toBe(true);
  });

  it.each([
    "Client network socket disconnected",
    "client network socket disconnected before secure TLS connection was established",
    "socket hang up",
    "read ECONNRESET",
    "connect ETIMEDOUT 54.239.28.85:443"
  ])("matches Node-level network error: %s", (msg) => {
    expect(isRetryableAmazonNetworkError(msg)).toBe(true);
  });

  it.each([
    "",
    "Page not found",
    "Something went wrong",
    "404 Not Found"
  ])("returns false for non-network error: %s", (msg) => {
    expect(isRetryableAmazonNetworkError(msg)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isRetryableSearchError
// ---------------------------------------------------------------------------
describe("isRetryableSearchError", () => {
  describe("search-specific patterns", () => {
  it.each([
    "Amazon returned a temporary error page",
    "Sorry! Something went wrong! Please try again.",
    "no-search-cards found on the page",
    "Timeout 30000ms exceeded waiting for s-search-result",
    "page.goto: Timeout 30000ms exceeded",
    "zero product cards returned for keyword"
  ])("matches: %s", (msg) => {
    expect(isRetryableSearchError(new Error(msg))).toBe(true);
  });
  });

  describe("inherits network-level errors", () => {
    it.each([
      "net::ERR_CONNECTION_RESET",
      "socket hang up",
      "read ECONNRESET"
    ])("matches: %s", (msg) => {
      expect(isRetryableSearchError(new Error(msg))).toBe(true);
    });
  });

  it("extracts message from Error instances", () => {
    expect(isRetryableSearchError(new Error("Something went wrong"))).toBe(true);
  });

  it("converts non-Error values via String()", () => {
    expect(isRetryableSearchError("Something went wrong")).toBe(true);
    expect(isRetryableSearchError(42)).toBe(false);
    expect(isRetryableSearchError(null)).toBe(false);
    expect(isRetryableSearchError(undefined)).toBe(false);
  });

  it.each([
    "Page loaded successfully",
    "no results found",
    "Timeout waiting for footer",
    "",
    "bestseller cards missing"
  ])("returns false for unrelated message: %s", (msg) => {
    expect(isRetryableSearchError(new Error(msg))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isRetryableCategoryError
// ---------------------------------------------------------------------------
describe("isRetryableCategoryError", () => {
  describe("category-specific patterns", () => {
    it.each([
      "Amazon returned a temporary error page",
      "Sorry! Something went wrong!",
      "no-bestseller-cards detected",
      "Best Sellers short page — only 10 items",
      "Best Sellers returned zero product cards",
      "Best Sellers returned zero new product cards for \"Ice Makers\" page 1.",
      "Timeout 30000ms exceeded for product-card selector",
      "Timeout 15000ms exceeded for gridItemRoot selector",
      "page.goto: Timeout 30000ms exceeded"
    ])("matches: %s", (msg) => {
      expect(isRetryableCategoryError(new Error(msg))).toBe(true);
    });
  });

  describe("inherits network-level errors", () => {
    it.each([
      "net::ERR_CONNECTION_ABORTED",
      "Client network socket disconnected",
      "connect ETIMEDOUT 52.94.225.100:443"
    ])("matches: %s", (msg) => {
      expect(isRetryableCategoryError(new Error(msg))).toBe(true);
    });
  });

  it("extracts message from Error instances", () => {
    expect(isRetryableCategoryError(new Error("Best Sellers short page"))).toBe(true);
  });

  it("converts non-Error values via String()", () => {
    expect(isRetryableCategoryError("Best Sellers short page")).toBe(true);
    expect(isRetryableCategoryError(null)).toBe(false);
    expect(isRetryableCategoryError(undefined)).toBe(false);
  });

  it.each([
    "Page loaded successfully",
    "no-search-cards",
    "zero product cards",
    "",
    "Timeout waiting for body"
  ])("returns false for unrelated message: %s", (msg) => {
    expect(isRetryableCategoryError(new Error(msg))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isOptionalBestSellerPageEnd
// ---------------------------------------------------------------------------
describe("isOptionalBestSellerPageEnd", () => {
  const matchingMessages = [
    "missing page for category Electronics",
    "We couldn't find that page",
    "We couldn\u2019t find that page", // smart apostrophe matched by .?
    "Wir konnten diese Seite leider nicht finden",
    "Nous n'avons pas pu trouver cette page",
    "No pudimos encontrar esa página",
    "Non siamo riusciti a trovare questa pagina",
    "お探しのページが見つかりません"
  ];

  it.each(matchingMessages)("matches when pageNo > required and collected > 0: %s", (msg) => {
    expect(isOptionalBestSellerPageEnd(new Error(msg), 5, 3, 10)).toBe(true);
  });

  it("returns false when pageNo <= requiredPageCount even with matching message", () => {
    expect(isOptionalBestSellerPageEnd(new Error("missing page for category"), 3, 3, 10)).toBe(false);
    expect(isOptionalBestSellerPageEnd(new Error("missing page for category"), 2, 5, 10)).toBe(false);
    expect(isOptionalBestSellerPageEnd(new Error("missing page for category"), 1, 1, 50)).toBe(false);
  });

  it("returns false when collected <= 0 even with matching message and pageNo > required", () => {
    expect(isOptionalBestSellerPageEnd(new Error("missing page for category"), 5, 3, 0)).toBe(false);
    expect(isOptionalBestSellerPageEnd(new Error("missing page for category"), 5, 3, -5)).toBe(false);
  });

  it("returns false for non-matching messages even when boundary conditions are met", () => {
    expect(isOptionalBestSellerPageEnd(new Error("Something went wrong"), 5, 3, 10)).toBe(false);
    expect(isOptionalBestSellerPageEnd(new Error("net::ERR_CONNECTION_RESET"), 5, 3, 10)).toBe(false);
    expect(isOptionalBestSellerPageEnd(new Error(""), 5, 3, 10)).toBe(false);
  });

  it("converts non-Error values via String()", () => {
    expect(isOptionalBestSellerPageEnd("missing page for category", 5, 3, 10)).toBe(true);
    expect(isOptionalBestSellerPageEnd(null, 5, 3, 10)).toBe(false);
    expect(isOptionalBestSellerPageEnd(undefined, 5, 3, 10)).toBe(false);
  });

  it("handles boundary: pageNo exactly one above requiredPageCount", () => {
    expect(isOptionalBestSellerPageEnd(new Error("missing page for category"), 4, 3, 1)).toBe(true);
  });

  it("handles boundary: collected exactly 1", () => {
    expect(isOptionalBestSellerPageEnd(new Error("couldn't find that page"), 5, 3, 1)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// isAmazonReviewBlockError / isRetryableReviewError
// ---------------------------------------------------------------------------
describe("review block detection", () => {
  const blockMessages = [
    "Amazon blocked review collection for ASIN B012345678 page 1. Screenshot: x.png",
    "Amazon blocked review collection for ASIN B012345678 page 2",
    "amazon blocked REVIEW collection for ASIN X"
  ];

  it.each(blockMessages)("isAmazonReviewBlockError detects: %s", (msg) => {
    expect(isAmazonReviewBlockError(new Error(msg))).toBe(true);
  });

  it.each([
    "net::ERR_CONNECTION_RESET",
    "no-review-cards",
    "Timeout 30000ms exceeded waiting for review cards",
    "Something went wrong"
  ])("isAmazonReviewBlockError ignores non-block errors: %s", (msg) => {
    expect(isAmazonReviewBlockError(new Error(msg))).toBe(false);
  });

  // Core contract: a block must NOT be retried inside the collector — retrying
  // a CAPTCHA hammers the page. It propagates so the pipeline can cooldown.
  it.each(blockMessages)("block errors are NOT retryable: %s", (msg) => {
    expect(isRetryableReviewError(new Error(msg))).toBe(false);
  });

  it.each([
    "net::ERR_CONNECTION_RESET",
    "socket hang up",
    "Amazon returned a temporary error page",
    "no-review-cards found on the page",
    "Timeout waiting for review-card selector"
  ])("transient review errors ARE retryable: %s", (msg) => {
    expect(isRetryableReviewError(new Error(msg))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// robot-check gate passed
// ---------------------------------------------------------------------------
describe("isRobotCheckGatePassed", () => {
  const passedMessage =
    'Amazon robot-check gate passed for search "ice maker" page 1. Re-opening the page with the clearance cookie.';

  it("matches the guard's message", () => {
    expect(isRobotCheckGatePassed(passedMessage)).toBe(true);
  });

  // The gate is gone and the clearance cookie is set, so one re-navigation is
  // cheap and expected to work — every collector must retry it.
  it("is retryable for every collector", () => {
    expect(isRetryableSearchError(new Error(passedMessage))).toBe(true);
    expect(isRetryableCategoryError(new Error(passedMessage))).toBe(true);
    expect(isRetryableReviewError(new Error(passedMessage))).toBe(true);
  });

  // A real block (unpassable gate) must still not be retried.
  it("never treats a real block as passed", () => {
    const blocked = 'Amazon blocked review collection for ASIN X page 1. Screenshot: data/x.png';
    expect(isRobotCheckGatePassed(blocked)).toBe(false);
    expect(isAmazonReviewBlockError(new Error(blocked))).toBe(true);
    expect(isRetryableReviewError(new Error(blocked))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Unified block, throttle, classification, and backoff helpers
// ---------------------------------------------------------------------------
describe("classifyCollectionError & classifiers", () => {
  it("detects block errors across all surfaces without matching robot-check passed", () => {
    expect(isAmazonBlockError(new Error('Amazon blocked search collection for "ice" page 1'))).toBe(true);
    expect(isAmazonBlockError(new Error('Amazon blocked category collection for "Ice" page 1'))).toBe(true);
    expect(isAmazonBlockError(new Error("Amazon blocked review collection for ASIN B0123 page 1"))).toBe(true);
    expect(isAmazonBlockError(new Error("Amazon blocked detail collection for ASIN B0123 (HTTP 403)"))).toBe(true);
    expect(isAmazonBlockError(new Error("Amazon robot-check gate passed for search"))).toBe(false);
  });

  it("detects throttle errors and preserves Retry-After / httpStatus", () => {
    const throttle = new AmazonThrottleError("Amazon throttled search collection (HTTP 429)", 429, 30_000);
    expect(isAmazonThrottleError(throttle)).toBe(true);
    expect(isRetryableSearchError(throttle)).toBe(true);
    expect(isRetryableCategoryError(throttle)).toBe(true);
    expect(isRetryableReviewError(throttle)).toBe(false);
    expect(isRetryableReviewError(new AmazonThrottleError("HTTP 503", 503))).toBe(true);

    expect(classifyCollectionError(throttle)).toMatchObject({
      category: "throttled",
      retryable: true,
      httpStatus: 429,
      retryAfterMs: 30_000
    });
  });

  it("classifies sign-in wall, redirect, proxy exhaustion, not_found, network, timeout, and transient errors", () => {
    const signIn = new AmazonSignInWallError("Amazon redirected to sign-in wall", "https://www.amazon.com/ap/signin");
    expect(isRetryableSearchError(signIn)).toBe(false);
    expect(isRetryableCategoryError(signIn)).toBe(false);
    expect(isRetryableReviewError(signIn)).toBe(false);
    expect(classifyCollectionError(signIn).category).toBe("signin");

    const redirect = new MarketplaceRedirectError(
      { requestedHost: "www.amazon.com", servedHost: "www.amazon.sg", servedUrl: "https://www.amazon.sg/" },
      "test"
    );
    expect(classifyCollectionError(redirect)).toMatchObject({ category: "redirect", retryable: false });

    const proxyErr = Object.assign(new Error("Proxy pool exhausted"), { name: "ProxyPoolExhaustedError" });
    expect(classifyCollectionError(proxyErr)).toMatchObject({ category: "proxy_exhausted", retryable: true });

    expect(classifyCollectionError(new Error("Amazon returned a missing page for detail B0123"))).toMatchObject({
      category: "not_found",
      retryable: false
    });
    expect(classifyCollectionError(new Error("net::ERR_HTTP2_PROTOCOL_ERROR"))).toMatchObject({
      category: "network",
      retryable: true
    });
    expect(classifyCollectionError(new Error("page.goto: Timeout 30000ms exceeded"))).toMatchObject({
      category: "timeout",
      retryable: true
    });
    expect(classifyCollectionError(new Error("Amazon returned a temporary error page"))).toMatchObject({
      category: "transient",
      retryable: true
    });
  });

  it("computes exponential retry backoff with jitter and Retry-After floor", () => {
    expect(computeRetryDelayMs({ baseDelayMs: 2500, attempt: 1, jitterRatio: 0.2, random: () => 0.5 })).toBe(2500);
    expect(computeRetryDelayMs({ baseDelayMs: 2500, attempt: 2, jitterRatio: 0.2, random: () => 0 })).toBe(4000);
    expect(computeRetryDelayMs({ baseDelayMs: 2500, attempt: 3, jitterRatio: 0.2, random: () => 1 })).toBe(12000);
    expect(
      computeRetryDelayMs({ baseDelayMs: 2500, attempt: 1, jitterRatio: 0, retryAfterMs: 45_000 })
    ).toBe(45_000);
    expect(computeRetryDelayMs({ baseDelayMs: 20_000, attempt: 5, jitterRatio: 0, maxDelayMs: 60_000 })).toBe(60_000);
  });
});
