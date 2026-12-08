import type { Browser, BrowserContext, BrowserContextOptions, Page } from "playwright";
import { throwIfAborted } from "./abort.js";
import { getBrowserProxyUrl, setDeliveryZipCode } from "./browser.js";
import { blockHeavyResources, defaultZipCode, intEnv, normalizeMarketplaceHost } from "./config.js";

const verifiedDeliveryTargets = new WeakMap<BrowserContext, string>();
const contextProxyKeys = new WeakMap<BrowserContext, string>();
const closingContexts = new WeakMap<BrowserContext, Promise<void>>();

export async function closeAmazonContext(context?: BrowserContext): Promise<void> {
  if (!context) return;
  let closing = closingContexts.get(context);
  if (!closing) {
    closing = context.close().catch(() => undefined);
    closingContexts.set(context, closing);
  }
  await closing;
}

export function deliveryZipTarget(marketplace: string, zipCode?: string | null): string {
  return `${normalizeMarketplaceHost(marketplace)}|${defaultZipCode(zipCode, marketplace)}`;
}

export function hasVerifiedDeliveryZip(context: BrowserContext, target: string): boolean {
  return verifiedDeliveryTargets.get(context) === target;
}

export function markDeliveryZipVerified(context: BrowserContext, target: string): void {
  verifiedDeliveryTargets.set(context, target);
  const proxyKey = contextProxyKeys.get(context);
  if (proxyKey) {
    zipFailureCooldownUntil.delete(`${proxyKey}|${target}`);
    return;
  }
  for (const key of zipFailureCooldownUntil.keys()) {
    if (key === target || key.endsWith(`|${target}`)) {
      zipFailureCooldownUntil.delete(key);
    }
  }
}

const TIMEZONE_BY_CODE: Record<string, string> = {
  US: "America/New_York",
  CA: "America/Toronto",
  UK: "Europe/London",
  GB: "Europe/London",
  DE: "Europe/Berlin",
  FR: "Europe/Paris",
  IT: "Europe/Rome",
  ES: "Europe/Madrid",
  JP: "Asia/Tokyo",
  AU: "Australia/Sydney",
  MX: "America/Mexico_City",
  BR: "America/Sao_Paulo",
  NL: "Europe/Amsterdam",
  SE: "Europe/Stockholm",
  PL: "Europe/Warsaw",
  BE: "Europe/Brussels",
  TR: "Europe/Istanbul",
  SG: "Asia/Singapore",
  IN: "Asia/Kolkata",
  AE: "Asia/Dubai",
  SA: "Asia/Riyadh",
  EG: "Africa/Cairo"
};

/** Longest suffixes first so `amazon.com.au`/`amazon.com.mx` are not read as `amazon.com`. */
const TIMEZONE_BY_HOST_SUFFIX: ReadonlyArray<readonly [string, string]> = [
  ["amazon.com.au", "Australia/Sydney"],
  ["amazon.com.mx", "America/Mexico_City"],
  ["amazon.com.br", "America/Sao_Paulo"],
  ["amazon.com.tr", "Europe/Istanbul"],
  ["amazon.co.uk", "Europe/London"],
  ["amazon.co.jp", "Asia/Tokyo"],
  ["amazon.ca", "America/Toronto"],
  ["amazon.de", "Europe/Berlin"],
  ["amazon.fr", "Europe/Paris"],
  ["amazon.it", "Europe/Rome"],
  ["amazon.es", "Europe/Madrid"],
  ["amazon.nl", "Europe/Amsterdam"],
  ["amazon.se", "Europe/Stockholm"],
  ["amazon.pl", "Europe/Warsaw"],
  ["amazon.be", "Europe/Brussels"],
  ["amazon.sg", "Asia/Singapore"],
  ["amazon.in", "Asia/Kolkata"],
  ["amazon.ae", "Asia/Dubai"],
  ["amazon.sa", "Asia/Riyadh"],
  ["amazon.eg", "Africa/Cairo"],
  ["amazon.com", "America/New_York"]
];

/**
 * Maps marketplace identifiers to the appropriate browser timezone.
 * Using the correct timezone for each marketplace avoids a common bot fingerprint.
 */
function resolveTimezone(marketplace: string): string {
  const lower = marketplace.trim().toLowerCase();
  if (lower.length <= 2) {
    return TIMEZONE_BY_CODE[lower.toUpperCase()] ?? "America/New_York";
  }
  for (const [suffix, timezone] of TIMEZONE_BY_HOST_SUFFIX) {
    if (lower.includes(suffix)) return timezone;
  }
  return "America/New_York";
}

const CURRENCY_BY_MARKETPLACE_CODE: Record<string, string> = {
  US: "USD",
  CA: "CAD",
  UK: "GBP",
  GB: "GBP",
  DE: "EUR",
  FR: "EUR",
  IT: "EUR",
  ES: "EUR",
  NL: "EUR",
  BE: "EUR",
  JP: "JPY",
  AU: "AUD",
  MX: "MXN",
  BR: "BRL",
  SE: "SEK",
  PL: "PLN",
  TR: "TRY",
  SG: "SGD",
  IN: "INR",
  AE: "AED",
  SA: "SAR",
  EG: "EGP"
};

/** Longest suffixes first so `amazon.com.au`/`amazon.com.mx` are not read as `amazon.com`. */
const CURRENCY_BY_HOST_SUFFIX: ReadonlyArray<readonly [string, string]> = [
  ["amazon.com.au", "AUD"],
  ["amazon.com.mx", "MXN"],
  ["amazon.com.br", "BRL"],
  ["amazon.com.tr", "TRY"],
  ["amazon.co.uk", "GBP"],
  ["amazon.co.jp", "JPY"],
  ["amazon.ca", "CAD"],
  ["amazon.de", "EUR"],
  ["amazon.fr", "EUR"],
  ["amazon.it", "EUR"],
  ["amazon.es", "EUR"],
  ["amazon.nl", "EUR"],
  ["amazon.be", "EUR"],
  ["amazon.se", "SEK"],
  ["amazon.pl", "PLN"],
  ["amazon.sg", "SGD"],
  ["amazon.in", "INR"],
  ["amazon.ae", "AED"],
  ["amazon.sa", "SAR"],
  ["amazon.eg", "EGP"],
  ["amazon.com", "USD"]
];

/**
 * Currency preference cookie per Amazon site.
 */
export function marketplaceCurrency(marketplace: string): string | null {
  const lower = marketplace.trim().toLowerCase();
  if (lower.length <= 2) {
    return CURRENCY_BY_MARKETPLACE_CODE[lower.toUpperCase()] ?? null;
  }
  for (const [suffix, currency] of CURRENCY_BY_HOST_SUFFIX) {
    if (lower.includes(suffix)) return currency;
  }
  return null;
}

function hostPlatformToken(): string {
  if (process.platform === "darwin") return "Macintosh; Intel Mac OS X 10_15_7";
  if (process.platform === "linux") return "X11; Linux x86_64";
  return "Windows NT 10.0; Win64; x64";
}

/**
 * Generates a reduced Chrome User-Agent string aligned with the actual Chromium
 * major version (`browser.version()`) and host OS so `User-Agent` and `Sec-CH-UA`
 * Client Hints never diverge.
 */
function buildUserAgent(browser: Browser): string {
  const rawVersion = typeof browser.version === "function" ? browser.version() : "";
  const majorMatch = /^(\d+)/.exec(rawVersion.trim());
  const major = majorMatch ? majorMatch[1] : "136";
  return `Mozilla/5.0 (${hostPlatformToken()}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

export interface AmazonContextOptions {
  locale: string;
  acceptLanguage: string;
  marketplace: string;
  zipCode?: string | null;
  viewport?: BrowserContextOptions["viewport"];
  signal?: AbortSignal;
  /** Skip homepage delivery-ZIP setup (e.g., for review-only contexts). */
  skipDeliveryZip?: boolean;
  /** Optional cookies (such as `i18n-prefs`) added before delivery-ZIP setup. */
  initialCookies?: Parameters<BrowserContext["addCookies"]>[0];
}

export async function createAmazonContext(browser: Browser, options: AmazonContextOptions): Promise<BrowserContext> {
  const { signal } = options;
  throwIfAborted(signal);
  const context = await browser.newContext({
    locale: options.locale,
    timezoneId: resolveTimezone(options.marketplace),
    userAgent: buildUserAgent(browser),
    extraHTTPHeaders: {
      "Accept-Language": options.acceptLanguage
    },
    viewport: options.viewport ?? { width: 1920, height: 1080 }
  });
  const proxyKey = resolveProxyKeyForBrowser(browser);
  contextProxyKeys.set(context, proxyKey);

  if (signal) {
    const abortContext = () => { void closeAmazonContext(context); };
    signal.addEventListener("abort", abortContext, { once: true });
    context.once?.("close", () => signal.removeEventListener("abort", abortContext));
  }
  try {
    throwIfAborted(signal);
    if (options.initialCookies && options.initialCookies.length > 0 && typeof context.addCookies === "function") {
      await context.addCookies(options.initialCookies);
      throwIfAborted(signal);
    }
    if (!options.skipDeliveryZip) {
      await applyDeliveryZipCodeSafely(context, options.marketplace, options.zipCode, signal, proxyKey);
      throwIfAborted(signal);
    }
    return context;
  } catch (error) {
    await closeAmazonContext(context);
    throw error;
  }
}

/**
 * When a marketplace+postal combination has just failed for a given proxy/egress,
 * the next jobs keep paying the same setup cost only to fail again. A per-process
 * cooldown keyed by `${proxyKey}|${target}` prevents poisoning other healthy proxies
 * while sparing the failing egress. Set `AMAZON_ZIP_COOLDOWN_MS=0` to always retry.
 */
const zipFailureCooldownUntil = new Map<string, number>();

function zipFailureCooldownMs(): number {
  return intEnv("AMAZON_ZIP_COOLDOWN_MS", 300_000, 0, 86_400_000);
}

function resolveProxyKeyForBrowser(browser?: Browser | null): string {
  if (!browser || typeof getBrowserProxyUrl !== "function") return "direct";
  return getBrowserProxyUrl(browser) ?? "direct";
}

function resolveProxyKeyForScope(scope?: BrowserContext | Browser | null): string | null {
  if (!scope) return null;
  if (contextProxyKeys.has(scope as BrowserContext)) {
    return contextProxyKeys.get(scope as BrowserContext) ?? "direct";
  }
  const maybeContext = scope as Partial<BrowserContext>;
  if (typeof maybeContext.browser === "function") {
    return resolveProxyKeyForBrowser(maybeContext.browser());
  }
  return resolveProxyKeyForBrowser(scope as Browser);
}

/** Clears the per-process ZIP failure cooldown (tests and manual retries). */
export function resetDeliveryZipCooldown(): void {
  zipFailureCooldownUntil.clear();
}

/** Whether delivery-ZIP setup for this marketplace/ZIP is currently cooling down. */
export function isDeliveryZipInCooldown(
  marketplace: string,
  zipCode?: string | null,
  scope?: BrowserContext | Browser | null
): boolean {
  const target = deliveryZipTarget(marketplace, zipCode);
  const now = Date.now();
  const proxyKey = resolveProxyKeyForScope(scope);
  if (proxyKey !== null) {
    return (zipFailureCooldownUntil.get(`${proxyKey}|${target}`) ?? 0) > now;
  }
  if ((zipFailureCooldownUntil.get(`direct|${target}`) ?? 0) > now) {
    return true;
  }
  for (const [key, until] of zipFailureCooldownUntil.entries()) {
    if ((key === target || key.endsWith(`|${target}`)) && until > now) {
      return true;
    }
  }
  return false;
}

async function installZipResourceBlocker(page: Page): Promise<void> {
  if (typeof page.route !== "function" || !blockHeavyResources()) {
    return;
  }
  await page.route("**/*", (route) => {
    const resourceType = route.request().resourceType();
    if (resourceType === "image" || resourceType === "media" || resourceType === "font") {
      route.abort().catch(() => undefined);
      return;
    }
    route.continue().catch(() => undefined);
  });
}

async function applyDeliveryZipCodeSafely(
  context: BrowserContext,
  marketplace: string,
  zipCode: string | null | undefined,
  signal: AbortSignal | undefined,
  proxyKey: string
): Promise<void> {
  const target = deliveryZipTarget(marketplace, zipCode);
  const cooldownKey = `${proxyKey}|${target}`;
  const cooldownUntil = zipFailureCooldownUntil.get(cooldownKey) ?? 0;
  if (cooldownUntil > Date.now()) {
    const seconds = Math.ceil((cooldownUntil - Date.now()) / 1000);
    console.warn(
      `[Collector] Delivery ZIP ${defaultZipCode(zipCode, marketplace)} for ${marketplace} skipped: recent attempt failed, retrying in ${seconds}s (AMAZON_ZIP_COOLDOWN_MS).`
    );
    return;
  }
  let zipPage: Page | undefined;
  try {
    zipPage = await context.newPage();
    await installZipResourceBlocker(zipPage);
    throwIfAborted(signal);
    await withTimeout(setDeliveryZipCode(zipPage, marketplace, zipCode), zipSetupTimeoutMs(), "Delivery ZIP setup");
    throwIfAborted(signal);
    verifiedDeliveryTargets.set(context, target);
    zipFailureCooldownUntil.delete(cooldownKey);
  } catch (error) {
    throwIfAborted(signal);
    const cooldown = zipFailureCooldownMs();
    if (cooldown > 0) {
      zipFailureCooldownUntil.set(cooldownKey, Date.now() + cooldown);
    }
    // A ZIP failure is not fatal, but it silently changes what the data means:
    // every price/BSR on this context is for whatever market Amazon picked. Say so
    // in one line, with the location Amazon actually served.
    const reportedLocation = zipPage ? await readDeliveryLocation(zipPage) : "";
    console.warn(
      `[Collector] Delivery ZIP ${zipCode ?? "(default)"} was NOT applied; Amazon's own location wins, so prices/BSR may be for the wrong market.` +
        ` Current location: ${reportedLocation || "unknown"}.` +
        ` Reason: ${firstErrorLine(error instanceof Error ? error.message : String(error))}`
    );
  } finally {
    await zipPage?.close().catch(() => undefined);
  }
}

/**
 * Overall cap on ZIP setup. The individual interactions are already bounded, but a
 * page that keeps painting overlays can still chain them; this guarantees the
 * context is handed back to the collector even when the widget never settles.
 */
function zipSetupTimeoutMs(): number {
  return intEnv("AMAZON_ZIP_SETUP_TIMEOUT_MS", 25_000, 1_000, 120_000);
}

async function withTimeout<T>(work: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return work;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not finish within ${timeoutMs}ms`)), timeoutMs);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    if (timer) clearTimeout(timer);
    // The losing branch keeps running until the page is closed; never let it surface
    // as an unhandled rejection.
    work.catch(() => undefined);
  }
}

/** Best-effort read of the delivery header so a ZIP failure is diagnosable. */
async function readDeliveryLocation(page: Page): Promise<string> {
  try {
    const text = await page
      .locator("#glow-ingress-line2, #nav-global-location-popover-link, #nav-global-location-slot")
      .first()
      .innerText({ timeout: 2000 });
    return text.replace(/\s+/g, " ").trim().slice(0, 80);
  } catch {
    return "";
  }
}

/** Playwright errors carry a multi-line call log; keep console output to one line. */
function firstErrorLine(message: string): string {
  return message.split(/\r?\n/).find((line) => line.trim())?.trim() ?? message;
}
