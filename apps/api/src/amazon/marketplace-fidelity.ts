import type { Page } from "playwright";
import { normalizeMarketplaceHost } from "./config.js";

/**
 * Which market actually served the request.
 *
 * Amazon geo-redirects shoppers: a request to `amazon.com` issued from a
 * Singapore egress lands on `amazon.sg`, where prices are in S$ and the
 * best-seller ranks describe a different catalogue. The old collector read
 * whatever page came back and stored it under the configured marketplace, so a
 * US monitor silently filled with Singapore prices and ranks — wrong business
 * data with no marker in the database.
 *
 * This guard compares the host that actually served the document with the
 * marketplace the monitor asked for. `strict` (the default) refuses to store
 * foreign-market data; `warn` keeps collecting and logs once; `off` disables
 * the check.
 */
export type MarketplaceFidelityMode = "strict" | "warn" | "off";

export interface MarketplaceRedirect {
  /** Host the monitor requested, e.g. `www.amazon.com`. */
  requestedHost: string;
  /** Host that actually served the document, e.g. `www.amazon.sg`. */
  servedHost: string;
  /** Full URL that was served, useful in the failure message. */
  servedUrl: string;
}

export function marketplaceFidelityMode(): MarketplaceFidelityMode {
  const raw = (process.env.AMAZON_MARKETPLACE_FIDELITY ?? "").trim().toLowerCase();
  if (raw === "off") return "off";
  if (raw === "warn") return "warn";
  return "strict";
}

/**
 * The Amazon country site of a host (`www.amazon.co.uk` → `co.uk`).
 *
 * Comparing this suffix instead of the whole host makes `m.amazon.com` and
 * `www.amazon.com` the same market, while `amazon.com` and `amazon.sg` stay
 * distinct.
 */
function amazonSiteSuffix(host: string): string | null {
  const normalized = host.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "");
  const withoutPrefix = normalized.replace(/^(?:www|m|smile)\./, "");
  const match = /^amazon\.(.+)$/.exec(withoutPrefix);
  return match?.[1] ?? null;
}

/** Host of a URL, lower-cased and `www.`-stripped. `null` when unparseable. */
export function servedHostOf(pageUrl: string): string | null {
  try {
    const host = new URL(pageUrl).hostname.trim().toLowerCase();
    return host ? host.replace(/^www\./, "") : null;
  } catch {
    return null;
  }
}

/**
 * Detect that the document came from a different Amazon country site than the
 * requested marketplace. Returns `null` when the market matches (or either side
 * cannot be parsed).
 */
export function detectMarketplaceRedirect(pageUrl: string, marketplace: string): MarketplaceRedirect | null {
  const servedHost = servedHostOf(pageUrl);
  if (!servedHost) {
    return null;
  }
  let requestedHost: string;
  try {
    requestedHost = normalizeMarketplaceHost(marketplace).replace(/^www\./, "");
  } catch {
    return null;
  }

  const requestedSuffix = amazonSiteSuffix(requestedHost);
  const servedSuffix = amazonSiteSuffix(servedHost);
  if (requestedSuffix && servedSuffix) {
    return requestedSuffix === servedSuffix
      ? null
      : {
          requestedHost: `www.${requestedHost}`,
          servedHost: servedHost.startsWith("amazon.") ? `www.${servedHost}` : servedHost,
          servedUrl: pageUrl
        };
  }

  // Non-Amazon (custom host in tests) — fall back to an exact host comparison.
  const sameHost = requestedHost === servedHost || servedHost.endsWith(`.${requestedHost}`);
  return sameHost ? null : { requestedHost, servedHost, servedUrl: pageUrl };
}

export class MarketplaceRedirectError extends Error {
  readonly redirect: MarketplaceRedirect;

  constructor(redirect: MarketplaceRedirect, label: string) {
    super(
      `Amazon redirected ${label} from ${redirect.requestedHost} to ${redirect.servedHost}: the collection egress ` +
        `is being geo-redirected, so prices and ranks would belong to the ${redirect.servedHost} market, not ` +
        `${redirect.requestedHost}. Point AMAZON_COLLECT_PROXIES at an exit in the target market, or set ` +
        `AMAZON_MARKETPLACE_FIDELITY=warn to collect anyway (wrong-market values get stored). Served URL: ${redirect.servedUrl}`
    );
    this.name = "MarketplaceRedirectError";
    this.redirect = redirect;
  }
}

export function isMarketplaceRedirectError(error: unknown): error is MarketplaceRedirectError {
  if (error instanceof MarketplaceRedirectError) {
    return true;
  }
  if (!error || typeof error !== "object") {
    return false;
  }
  const maybe = error as { name?: unknown; message?: unknown };
  if (maybe.name === "MarketplaceRedirectError") {
    return true;
  }
  return typeof maybe.message === "string" && /^Amazon redirected .+ from .+ to .+/i.test(maybe.message);
}

const warnedHosts = new Set<string>();

/** Reset the once-per-process warning state (tests / long-lived workers). */
export function resetMarketplaceFidelityWarnings(): void {
  warnedHosts.clear();
}

function warnOnce(redirect: MarketplaceRedirect, label: string): void {
  const key = `${redirect.requestedHost}->${redirect.servedHost}`;
  if (warnedHosts.has(key)) {
    return;
  }
  warnedHosts.add(key);
  console.warn(
    `[Collector] ${label}: expected ${redirect.requestedHost} but Amazon served ${redirect.servedHost}. ` +
      `Prices and ranks from this page are ${redirect.servedHost} market data; stored values will be wrong unless ` +
      `the egress matches the marketplace. Set AMAZON_COLLECT_PROXIES for a target-market exit, or ` +
      `AMAZON_MARKETPLACE_FIDELITY=strict to fail collection instead.`
  );
}

/**
 * Guard called after every page navigation that produces business data.
 * Throws `MarketplaceRedirectError` in `strict` mode.
 */
export async function assertMarketplaceFidelity(page: Page, marketplace: string, label: string): Promise<void> {
  const mode = marketplaceFidelityMode();
  if (mode === "off") {
    return;
  }
  const currentUrl = typeof page.url === "function" ? page.url() : "";
  const redirect = detectMarketplaceRedirect(currentUrl, marketplace);
  if (!redirect) {
    return;
  }
  if (mode === "strict") {
    throw new MarketplaceRedirectError(redirect, label);
  }
  warnOnce(redirect, label);
}
