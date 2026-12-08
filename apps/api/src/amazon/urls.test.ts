import { afterEach, describe, expect, it, vi } from "vitest";
import type { KeywordMonitor } from "@amazon-monitor/shared";
import { buildBestSellerPageUrl, buildReviewPageUrl, buildSearchUrl } from "./urls.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

function keyword(overrides: Partial<KeywordMonitor> = {}): KeywordMonitor {
  return {
    id: 7,
    orgId: 1,
    keyword: "ice maker",
    marketplace: "amazon.com",
    priority: "normal",
    language: "en_US",
    categoryTag: null,
    zipCode: "97201",
    crawlPages: 2,
    status: "enabled",
    createdAt: "2026-05-19T00:00:00.000Z",
    updatedAt: "2026-05-19T00:00:00.000Z",
    lastCollectedAt: null,
    todayStatus: "pending",
    ...overrides
  };
}

describe("buildSearchUrl", () => {
  it("encodes the keyword and keeps the page number in the query", () => {
    expect(buildSearchUrl(keyword({ keyword: "ice maker & filter" }), 2)).toBe(
      "https://www.amazon.com/s?k=ice+maker+%26+filter&page=2"
    );
  });

  it("rejects a marketplace outside the whitelist", () => {
    expect(() => buildSearchUrl(keyword({ marketplace: "amazon.com.evil.tld" }), 1)).toThrow();
  });

  it("formats language query parameter with underscores when enabled", () => {
    vi.stubEnv("AMAZON_COLLECT_INCLUDE_LANGUAGE_PARAM", "true");
    expect(buildSearchUrl(keyword({ language: "en-US" }), 1)).toBe(
      "https://www.amazon.com/s?k=ice+maker&page=1&language=en_US"
    );
    expect(buildSearchUrl(keyword({ marketplace: "amazon.de", language: "de-DE" }), 1)).toBe(
      "https://www.amazon.de/s?k=ice+maker&page=1&language=de_DE"
    );
  });
});

describe("buildBestSellerPageUrl", () => {
  it.each([
    "amazon.com",
    "amazon.ca",
    "amazon.co.uk",
    "amazon.de",
    "amazon.fr",
    "amazon.it",
    "amazon.es",
    "amazon.co.jp",
    "amazon.com.au"
  ])("still builds %s Best Sellers URLs (real collection path)", (marketplace) => {
    const url = buildBestSellerPageUrl(`https://www.${marketplace}/Best-Sellers/zgbs`, 2);
    expect(url).toBe(`https://www.${marketplace}/Best-Sellers/zgbs?pg=2`);
  });

  it("keeps page 1 clean and adds pg for later pages", () => {
    const base = "https://www.amazon.com/Best-Sellers-Home-Kitchen-Ice-Makers/zgbs/home-garden/2399939011?ref_=zg_bs_nav";
    expect(buildBestSellerPageUrl(base, 1)).toBe(base);
    expect(buildBestSellerPageUrl(base, 2)).toBe(`${base}&pg=2`);
  });

  it("tolerates Amazon-owned hosts that are not on the marketplace allowlist", () => {
    // A row stored before the strict gate existed must keep collecting instead of
    // hard-failing: mobile, the legacy smile redirect, untargeted markets and the
    // sign-in page an interrupted navigation can land on.
    for (const host of [
      "m.amazon.com",
      "smile.amazon.com",
      "www.amazon.in",
      "www.amazon.com.mx",
      "www.amazon.com.br",
      "www.amazon.nl",
      "www.amazon.se",
      "www.amazon.pl",
      "www.amazon.be",
      "www.amazon.com.tr",
      "www.amazon.ae",
      "www.amazon.sa",
      "www.amazon.eg",
      "www.amazon.sg"
    ]) {
      expect(buildBestSellerPageUrl(`https://${host}/Best-Sellers/zgbs`, 1)).toBe(
        `https://${host}/Best-Sellers/zgbs`
      );
    }
  });

  it.each([
    "https://amazon.com.evil.tld/Best-Sellers/zgbs",
    "https://www.amazon.com.net/Best-Sellers/zgbs",
    "https://evil.tld/Best-Sellers/zgbs",
    "http://127.0.0.1:4000/internal",
    "http://169.254.169.254/latest/meta-data/",
    "https://localhost/Best-Sellers/zgbs",
    "javascript:alert(1)",
    "file:///C:/Windows/win.ini",
    "data:text/html,<script>alert(1)</script>",
    "relative/bestsellers"
  ])("refuses to navigate the collector to %s", (categoryUrl) => {
    expect(() => buildBestSellerPageUrl(categoryUrl, 1)).toThrow();
  });

  it("keeps a sign-in redirect target usable (interrupted collection lands there)", () => {
    const signIn = "https://www.amazon.com/ap/signin?openid.return_to=%2FBest-Sellers%2Fzgbs";
    expect(() => buildBestSellerPageUrl(signIn, 1)).not.toThrow();
  });

  it("throws a 400-shaped error that names the offending host but not userinfo", () => {
    try {
      buildBestSellerPageUrl("https://user:secret@evil.tld/zgbs", 1);
      throw new Error("expected buildBestSellerPageUrl to throw");
    } catch (error) {
      expect((error as { statusCode?: number }).statusCode).toBe(400);
      expect((error as Error).message).toContain("categoryUrl");
      expect((error as Error).message).toContain("evil.tld");
      expect((error as Error).message).not.toContain("secret");
    }
  });
});

describe("buildReviewPageUrl", () => {
  it("builds the natural review-list shape for the marketplace", () => {
    expect(buildReviewPageUrl("amazon.com", "B0FIXTURE1", 1)).toBe(
      "https://www.amazon.com/product-reviews/B0FIXTURE1/?sortBy=recent&reviewerType=all_reviews"
    );
  });

  it("keeps the requested star bucket and page", () => {
    expect(buildReviewPageUrl("amazon.co.uk", "B0FIXTURE1", 3, { filterByStar: "critical" })).toBe(
      "https://www.amazon.co.uk/product-reviews/B0FIXTURE1/?sortBy=recent&reviewerType=all_reviews&filterByStar=critical&pageNumber=3"
    );
  });

  it("cannot be steered off the marketplace by a corrupt ASIN", () => {
    const url = buildReviewPageUrl("amazon.com", "../../evil.tld/", 1);
    expect(url.startsWith("https://www.amazon.com/product-reviews/")).toBe(true);
    expect(new URL(url).origin).toBe("https://www.amazon.com");
    expect(url).not.toContain("evil.tld/");
  });

  it("rejects a marketplace outside the whitelist", () => {
    expect(() => buildReviewPageUrl("amazon.com.evil.tld", "B0FIXTURE1", 1)).toThrow();
  });
});
