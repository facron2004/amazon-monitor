/**
 * Amazon domain whitelist for SSRF prevention and URL validation.
 * All Amazon site URLs used throughout the project should be validated
 * through these functions — not ad-hoc regexes in individual routes.
 */

const ALLOWED_AMAZON_HOSTS = new Set([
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
  "www.amazon.com.au",
]);

const MARKETPLACE_HOST_BY_CODE: Record<string, string> = {
  US: "www.amazon.com",
  CA: "www.amazon.ca",
  UK: "www.amazon.co.uk",
  GB: "www.amazon.co.uk",
  DE: "www.amazon.de",
  FR: "www.amazon.fr",
  IT: "www.amazon.it",
  ES: "www.amazon.es",
  JP: "www.amazon.co.jp",
  AU: "www.amazon.com.au"
};

/**
 * Check whether a hostname is an allowed Amazon domain.
 * Used for SSRF prevention — only known Amazon hosts are permitted.
 */
export function isAllowedAmazonHost(hostname: string): boolean {
  return ALLOWED_AMAZON_HOSTS.has(hostname.toLowerCase());
}

export function normalizeAmazonMarketplaceHost(marketplace: string): string {
  const trimmed = marketplace.trim();
  const codeHost = MARKETPLACE_HOST_BY_CODE[trimmed.toUpperCase()];
  if (codeHost) {
    return codeHost;
  }

  const host = trimmed.replace(/^https?:\/\//i, "").replace(/[/?#].*$/, "");
  const normalizedHost = host.toLowerCase().startsWith("amazon.") ? `www.${host}` : host;
  const lowerHost = normalizedHost.toLowerCase();
  if (!isAllowedAmazonHost(lowerHost)) {
    throw Object.assign(new Error("marketplace must be a supported Amazon marketplace"), { statusCode: 400 });
  }
  return lowerHost;
}

export function isAllowedAmazonMarketplace(marketplace: string): boolean {
  try {
    normalizeAmazonMarketplaceHost(marketplace);
    return true;
  } catch {
    return false;
  }
}

/**
 * Validate that a URL points to an allowed Amazon domain.
 * Throws with statusCode 400 if the URL is invalid, non-http(s),
 * or points to a non-Amazon host.
 */
export function assertAmazonUrl(input: string): void {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw Object.assign(new Error("categoryUrl must be a valid URL"), { statusCode: 400 });
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw Object.assign(new Error("Only http/https URLs are allowed"), { statusCode: 400 });
  }

  if (!isAllowedAmazonHost(parsed.hostname)) {
    throw Object.assign(new Error("categoryUrl must be an Amazon URL"), { statusCode: 400 });
  }
}

/**
 * Every Amazon *storefront* host the collector may legitimately navigate to.
 *
 * `ALLOWED_AMAZON_HOSTS` above is the strict gate for user input: it only holds
 * the nine marketplaces this build collects, with `www.`. The navigation guard
 * below has to be wider, because the browser also legitimately lands on hosts
 * that are not user-configurable:
 *
 *   - mobile / legacy aliases of the same site (`m.amazon.com`, `smile.amazon.com`)
 *   - sign-in redirects (`www.amazon.com/ap/signin`, `www.amazon.co.uk/ap/signin`)
 *   - Amazon storefronts this build does not target yet (`amazon.in`, `amazon.ae`,
 *     `amazon.com.mx`, …) — a monitor/import stored before the strict gate must
 *     keep working instead of turning into a hard failure
 *
 * It is an explicit list rather than a `amazon.*` pattern on purpose: a pattern
 * such as `amazon\.[a-z]{2,4}(\.[a-z]{2})?` also matches registrable lookalikes
 * (`amazon.com.net`, `amazon.com.io`) that a third party can own. Every entry
 * here is an Amazon-registered domain, so a match can only reach Amazon.
 */
const AMAZON_STOREFRONT_HOSTS = new Set([
  "amazon.com",
  "amazon.ca",
  "amazon.com.mx",
  "amazon.com.br",
  "amazon.co.uk",
  "amazon.de",
  "amazon.fr",
  "amazon.it",
  "amazon.es",
  "amazon.nl",
  "amazon.se",
  "amazon.pl",
  "amazon.be",
  "amazon.com.tr",
  "amazon.co.jp",
  "amazon.in",
  "amazon.ae",
  "amazon.sa",
  "amazon.eg",
  "amazon.sg",
  "amazon.com.au",
  "amazon.cn"
]);

/** Host prefixes that serve the same storefront (`www.` default, mobile, legacy smile). */
const AMAZON_STOREFRONT_PREFIXES = ["www.", "m.", "smile."];

/**
 * Check whether a hostname belongs to an Amazon storefront (or one of its
 * mobile / smile / bare aliases). A trailing dot (absolute FQDN form) and
 * casing are normalised away; everything else must match exactly.
 */
export function isAmazonOwnedHost(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!normalized) {
    return false;
  }
  if (AMAZON_STOREFRONT_HOSTS.has(normalized)) {
    return true;
  }
  return AMAZON_STOREFRONT_PREFIXES.some(
    (prefix) => normalized.startsWith(prefix) && AMAZON_STOREFRONT_HOSTS.has(normalized.slice(prefix.length))
  );
}

/**
 * Validate a URL the collector is about to *navigate* to (browser sink).
 *
 * Route-level `assertAmazonUrl` is the real gate for user input; this is the
 * last line of defence at the point of use, so a URL that reached the store
 * through a path that skipped the route (agent tool, import, restored backup,
 * hand-edited row) can never make Playwright load an arbitrary origin.
 *
 * Deliberately more permissive than `assertAmazonUrl` about *which* Amazon
 * host is allowed (see `isAmazonOwnedHost`) so real collection is unaffected.
 * Redirects are followed by the browser, not by this guard: the post-redirect
 * landing URL is checked separately by `amazon/marketplace-fidelity.ts`.
 */
export function assertAmazonNavigationUrl(input: string, label = "url"): void {
  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    throw Object.assign(new Error(`${label} must be a valid URL`), { statusCode: 400 });
  }

  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw Object.assign(new Error(`${label} must use http or https`), { statusCode: 400 });
  }

  if (!isAmazonOwnedHost(parsed.hostname)) {
    // Only the host is echoed: the raw URL can carry userinfo/tokens.
    throw Object.assign(
      new Error(`${label} must point to an Amazon domain (got ${JSON.stringify(parsed.hostname)})`),
      { statusCode: 400 }
    );
  }
}
