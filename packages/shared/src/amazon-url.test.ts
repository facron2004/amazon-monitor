import { describe, expect, it } from "vitest";
import {
  assertAmazonNavigationUrl,
  assertAmazonUrl,
  isAllowedAmazonHost,
  isAllowedAmazonMarketplace,
  isAmazonOwnedHost,
  normalizeAmazonMarketplaceHost
} from "./amazon-url.js";

describe("amazon marketplace host normalization", () => {
  it.each([
    ["US", "www.amazon.com"],
    ["UK", "www.amazon.co.uk"],
    ["GB", "www.amazon.co.uk"],
    ["DE", "www.amazon.de"],
    ["JP", "www.amazon.co.jp"],
    ["CA", "www.amazon.ca"],
    ["AU", "www.amazon.com.au"],
    ["FR", "www.amazon.fr"],
    ["IT", "www.amazon.it"],
    ["ES", "www.amazon.es"],
    ["amazon.com", "www.amazon.com"],
    ["amazon.ca", "www.amazon.ca"],
    ["https://www.amazon.com.au/bestsellers", "www.amazon.com.au"],
    ["https://www.amazon.co.jp/bestsellers", "www.amazon.co.jp"]
  ])("normalizes %s to %s", (input, expected) => {
    expect(normalizeAmazonMarketplaceHost(input)).toBe(expected);
  });

  it.each(["example.com", "amazon.com.evil.test", "localhost:3000"])("rejects %s", (input) => {
    expect(isAllowedAmazonMarketplace(input)).toBe(false);
    expect(() => normalizeAmazonMarketplaceHost(input)).toThrow("marketplace must be a supported Amazon marketplace");
  });
});

/**
 * Every marketplace the collector targets has to keep working. If a future
 * tightening of the whitelist drops one of these, collection for that market
 * silently starts failing, so the positive half of the table is as important
 * as the attack half.
 */
const REAL_MARKETPLACE_HOSTS = [
  "amazon.com",
  "www.amazon.com",
  "amazon.ca",
  "www.amazon.ca",
  "amazon.co.uk",
  "www.amazon.co.uk",
  "amazon.de",
  "www.amazon.de",
  "amazon.fr",
  "www.amazon.fr",
  "amazon.it",
  "www.amazon.it",
  "amazon.es",
  "www.amazon.es",
  "amazon.co.jp",
  "www.amazon.co.jp",
  "amazon.com.au",
  "www.amazon.com.au"
];

describe("isAllowedAmazonHost", () => {
  it.each(REAL_MARKETPLACE_HOSTS)("accepts real marketplace host %s", (host) => {
    expect(isAllowedAmazonHost(host)).toBe(true);
  });

  it("is case-insensitive", () => {
    expect(isAllowedAmazonHost("AMAZON.COM")).toBe(true);
    expect(isAllowedAmazonHost("WwW.AmAzOn.Co.Uk")).toBe(true);
  });

  it.each([
    // hostname spoofing
    "amazon.com.evil.tld",
    "www.amazon.com.evil.tld",
    "amazon.co.uk.evil.tld",
    "evilamazon.com",
    "evil-tld.com",
    "amaz0n.com",
    "amazon.co",
    "amazon",
    // punycode / IDN look-alikes
    "xn--mazon-3ve.com",
    "xn--mazon-8vc.com",
    // loopback / metadata / private ranges
    "127.0.0.1",
    "localhost",
    "169.254.169.254",
    "[::1]",
    // trailing dot is not in the allowlist (the URL parser keeps it)
    "amazon.com.",
    "www.amazon.com."
  ])("rejects %s", (host) => {
    expect(isAllowedAmazonHost(host)).toBe(false);
  });
});

describe("assertAmazonUrl (user input gate)", () => {
  it.each(REAL_MARKETPLACE_HOSTS)("accepts https://%s/bestsellers", (host) => {
    expect(() => assertAmazonUrl(`https://${host}/bestsellers`)).not.toThrow();
  });

  /**
   * Attacker input → blocked? table.
   *
   * `parsed.hostname` is what the allowlist sees; the notes record the parser
   * behaviour each row relies on.
   */
  const ATTACK_TABLE: Array<[string, string]> = [
    // subdomain spoofing: allowlist is exact-match, not suffix-match
    ["https://amazon.com.evil.tld/bestsellers", "amazon.com.evil.tld"],
    ["https://www.amazon.com.evil.tld/", "www.amazon.com.evil.tld"],
    ["https://evilamazon.com/", "evilamazon.com"],
    // userinfo: the real host is what follows '@'
    ["https://amazon.com@evil.tld/", "evil.tld"],
    ["https://www.amazon.com:pass@evil.tld/", "evil.tld"],
    // non-http(s) schemes never reach the network through Playwright navigate
    ["javascript:alert(document.domain)", "javascript:"],
    ["file:///C:/Windows/win.ini", "file:"],
    ["data:text/html,<script>alert(1)</script>", "data:"],
    ["ftp://www.amazon.com/", "ftp:"],
    // IDN homograph: URL parser punycodes it, so it misses the allowlist
    ["https://\u0430mazon.com/", "xn--mazon-3ve.com"],
    // private + link-local targets
    ["http://127.0.0.1:4000/api/health", "127.0.0.1"],
    ["http://169.254.169.254/latest/meta-data/", "169.254.169.254"],
    ["http://[::1]/", "[::1]"],
    // hosts that look like Amazon but are not the configured marketplaces
    ["https://smile.amazon.com/", "smile.amazon.com"],
    ["https://m.amazon.com/", "m.amazon.com"],
    ["https://amazon.in/", "amazon.in"],
    // trailing dot: not in the allowlist
    ["https://amazon.com./", "amazon.com."]
  ];

  it.each(ATTACK_TABLE)("blocks %s", (url) => {
    expect(() => assertAmazonUrl(url)).toThrow();
  });

  it.each([
    ["AMAZON.COM", "https://AMAZON.COM/bestsellers"],
    ["amazon.com.", "https://amazon.com./bestsellers"],
    ["amazon.com@evil.tld", "https://amazon.com@evil.tld/"],
    ["amazon.com.evil.tld", "https://amazon.com.evil.tld/"],
    ["punycode аmazon.com", "https://\u0430mazon.com/"],
    ["trailing whitespace", "https://www.amazon.com/   "],
    ["leading whitespace", "   https://www.amazon.com/"],
    ["control chars around the URL", "\u0000https://www.amazon.com/\u0000"],
    ["embedded tab", "https://www.amazon.com/\t/bestsellers"],
    ["fragment trick", "https://www.amazon.com#@evil.tld"],
    ["backslash path trick", "https://www.amazon.com\\@evil.tld/"]
  ])("normalizes away %s before matching", (_label, url) => {
    // Rows that are *not* Amazon must still be blocked; the ones that survive
    // parser normalisation must land on an allowed host.
    let hostname = "";
    try {
      hostname = new URL(url).hostname.toLowerCase();
    } catch {
      // An unparseable URL is rejected by assertAmazonUrl's URL() guard.
      expect(() => assertAmazonUrl(url)).toThrow();
      return;
    }
    if (isAllowedAmazonHost(hostname)) {
      expect(() => assertAmazonUrl(url)).not.toThrow();
    } else {
      expect(() => assertAmazonUrl(url)).toThrow();
    }
  });

  it("still allows an explicit port on an allowed host (no internal redirect possible)", () => {
    // Documented residual: the gate pins the host but not the port. The host is
    // an Amazon domain, so this cannot reach a private service; it is recorded
    // here so the behaviour is intentional rather than accidental.
    expect(() => assertAmazonUrl("http://amazon.com:8080/bestsellers")).not.toThrow();
  });

  it("rejects unparseable input with a 400-shaped error", () => {
    expect(() => assertAmazonUrl("not a url")).toThrow("categoryUrl must be a valid URL");
    try {
      assertAmazonUrl("not a url");
    } catch (error) {
      expect((error as { statusCode?: number }).statusCode).toBe(400);
    }
  });
});

/**
 * Storefront hosts the collector can legitimately land on. Wider than the strict
 * input whitelist: mobile / legacy smile aliases, untargeted markets, and the
 * sign-in redirect target.
 */
const REAL_STOREFRONT_HOSTS = [
  "amazon.com",
  "www.amazon.com",
  "m.amazon.com",
  "smile.amazon.com",
  "amazon.ca",
  "www.amazon.ca",
  "amazon.com.mx",
  "www.amazon.com.mx",
  "amazon.com.br",
  "www.amazon.com.br",
  "amazon.co.uk",
  "www.amazon.co.uk",
  "amazon.de",
  "www.amazon.de",
  "amazon.fr",
  "www.amazon.fr",
  "amazon.it",
  "www.amazon.it",
  "amazon.es",
  "www.amazon.es",
  "amazon.nl",
  "www.amazon.nl",
  "amazon.se",
  "www.amazon.se",
  "amazon.pl",
  "www.amazon.pl",
  "amazon.be",
  "www.amazon.be",
  "amazon.com.tr",
  "www.amazon.com.tr",
  "amazon.co.jp",
  "www.amazon.co.jp",
  "amazon.in",
  "www.amazon.in",
  "amazon.ae",
  "www.amazon.ae",
  "amazon.sa",
  "www.amazon.sa",
  "amazon.eg",
  "www.amazon.eg",
  "amazon.sg",
  "www.amazon.sg",
  "amazon.com.au",
  "www.amazon.com.au",
  "amazon.cn",
  "www.amazon.cn"
];

describe("isAmazonOwnedHost + assertAmazonNavigationUrl (collector sink)", () => {
  it.each(REAL_STOREFRONT_HOSTS)("treats %s as an Amazon storefront", (host) => {
    expect(isAmazonOwnedHost(host)).toBe(true);
  });

  it("normalises casing and an absolute-FQDN trailing dot", () => {
    expect(isAmazonOwnedHost("WWW.AMAZON.CO.UK")).toBe(true);
    expect(isAmazonOwnedHost("www.amazon.com.")).toBe(true);
    expect(isAmazonOwnedHost("  www.amazon.de  ")).toBe(true);
  });

  it.each([
    "amazon.com.evil.tld",
    "www.amazon.com.evil.tld",
    "amazon.co.uk.evil.tld",
    "evilamazon.com",
    "evil.tld",
    // registrable lookalikes: a third party can own these, so a pure
    // "amazon.<tld>(.<cc>)" pattern would be unsafe — hence the explicit list
    "amazon.com.net",
    "amazon.co.net",
    "amazon.com.io",
    "amazon.com.de",
    // multi-level subdomains are not storefront aliases
    "www.m.amazon.com",
    "sub.www.amazon.com",
    "xn--mazon-3ve.com",
    "amaz0n.com",
    "amazon",
    "127.0.0.1",
    "169.254.169.254",
    "[::1]",
    "localhost",
    ""
  ])("does not treat %s as an Amazon storefront", (host) => {
    expect(isAmazonOwnedHost(host)).toBe(false);
  });

  it.each([
    // the nine collected marketplaces
    "https://www.amazon.com/Best-Sellers/zgbs",
    "https://www.amazon.co.uk/gp/bestsellers/appliances",
    "https://www.amazon.co.jp/Best-Sellers/zgbs",
    "https://www.amazon.com.au/Best-Sellers/zgbs",
    "https://www.amazon.ca/Best-Sellers/zgbs",
    // untargeted-but-real storefronts (legacy rows / future markets)
    "https://www.amazon.in/Best-Sellers/zgbs",
    "https://www.amazon.com.mx/Best-Sellers/zgbs",
    "https://www.amazon.com.br/gp/bestsellers",
    "https://www.amazon.ae/gp/bestsellers",
    "https://www.amazon.sg/gp/bestsellers",
    // mobile / smile aliases
    "https://m.amazon.com/Best-Sellers/zgbs",
    "https://smile.amazon.com/Best-Sellers/zgbs",
    // sign-in redirect target (an interrupted collection can land here)
    "https://www.amazon.com/ap/signin?openid.return_to=%2FBest-Sellers%2Fzgbs",
    "https://www.amazon.co.uk/ap/signin?openid.mode=checkid_setup",
    // bare host and http
    "https://amazon.de/Best-Sellers/zgbs",
    "http://www.amazon.de/Best-Sellers/zgbs"
  ])("allows collector navigation to %s", (url) => {
    expect(() => assertAmazonNavigationUrl(url)).not.toThrow();
  });

  it.each([
    "https://amazon.com.evil.tld/Best-Sellers/zgbs",
    "https://www.amazon.com.net/zgbs",
    "https://evil.tld/zgbs",
    "http://127.0.0.1:4000/internal",
    "http://169.254.169.254/latest/meta-data/",
    "https://localhost/zgbs",
    "javascript:alert(1)",
    "file:///C:/Windows/win.ini",
    "data:text/html,<script>alert(1)</script>",
    "ftp://www.amazon.com/",
    "not a url"
  ])("refuses to navigate the collector to %s", (url) => {
    expect(() => assertAmazonNavigationUrl(url)).toThrow();
  });

  it("does not echo the raw URL (userinfo) in the error message", () => {
    try {
      assertAmazonNavigationUrl("https://user:secret@evil.tld/gp/bestsellers", "categoryUrl");
      throw new Error("expected the guard to throw");
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain("evil.tld");
      expect(message).not.toContain("secret");
      expect(message).not.toContain("user:");
    }
  });
});
