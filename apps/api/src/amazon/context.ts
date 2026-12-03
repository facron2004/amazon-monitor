import type { Browser, BrowserContext, BrowserContextOptions, Page } from "playwright";
import { throwIfAborted } from "./abort.js";
import { setDeliveryZipCode } from "./browser.js";
import { defaultZipCode, intEnv, normalizeMarketplaceHost } from "./config.js";

const verifiedDeliveryTargets = new WeakMap<BrowserContext, string>();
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

/**
 * Maps marketplace identifiers to the appropriate browser timezone.
 * Using the correct timezone for each marketplace avoids a common bot fingerprint.
 */
function resolveTimezone(marketplace: string): string {
  const lower = marketplace.trim().toLowerCase();
  if (lower.includes("amazon.co.uk") || lower.includes("amazon.co.jp")) {
    if (lower.includes(".co.jp")) return "Asia/Tokyo";
    return "Europe/London";
  }
  if (lower.includes("amazon.de")) return "Europe/Berlin";
  if (lower.includes("amazon.ca")) return "America/Toronto";
  if (lower.includes("amazon.fr")) return "Europe/Paris";
  if (lower.includes("amazon.it")) return "Europe/Rome";
  if (lower.includes("amazon.es")) return "Europe/Madrid";
  if (lower.includes("amazon.com.au")) return "Australia/Sydney";
  if (lower === "uk" || lower === "gb") return "Europe/London";
  if (lower === "de") return "Europe/Berlin";
  if (lower === "jp") return "Asia/Tokyo";
  if (lower === "ca") return "America/Toronto";
  if (lower === "fr") return "Europe/Paris";
  if (lower === "it") return "Europe/Rome";
  if (lower === "es") return "Europe/Madrid";
  if (lower === "au") return "Australia/Sydney";
  return "America/New_York"; // default: US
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
  JP: "JPY",
  AU: "AUD"
};

/** Longest suffixes first so `amazon.com.au` is not read as `amazon.com`. */
const CURRENCY_BY_HOST_SUFFIX: ReadonlyArray<readonly [string, string]> = [
  ["amazon.com.au", "AUD"],
  ["amazon.ca", "CAD"],
  ["amazon.co.uk", "GBP"],
  ["amazon.co.jp", "JPY"],
  ["amazon.de", "EUR"],
  ["amazon.fr", "EUR"],
  ["amazon.it", "EUR"],
  ["amazon.es", "EUR"],
  ["amazon.com", "USD"]
];

/**
 * Currency preference cookie per Amazon site. The US site needs an explicit USD
 * preference; the other sites default to their own currency, so returning null
 * keeps their native display instead of forcing a wrong one.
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

/**
 * Generates a realistic Chrome User-Agent string with a randomized version.
 * The version range is kept recent to avoid triggering outdated-UA detection.
 */
function buildUserAgent(): string {
  // Chrome major version range: 130-136 (covers ~6 months of releases)
  const major = 130 + Math.floor(Math.random() * 7);
  const build = Math.floor(Math.random() * 7000);
  const patch = Math.floor(Math.random() * 200);
  return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.${build}.${patch} Safari/537.36`;
}

interface AmazonContextOptions {
  locale: string;
  acceptLanguage: string;
  marketplace: string;
  zipCode?: string | null;
  viewport?: BrowserContextOptions["viewport"];
  signal?: AbortSignal;
}

export async function createAmazonContext(browser: Browser, options: AmazonContextOptions): Promise<BrowserContext> {
  const { signal } = options;
  throwIfAborted(signal);
  const context = await browser.newContext({
    locale: options.locale,
    timezoneId: resolveTimezone(options.marketplace),
    userAgent: buildUserAgent(),
    extraHTTPHeaders: {
      "Accept-Language": options.acceptLanguage
    },
    viewport: options.viewport ?? { width: 1920, height: 1080 },
    ...(options.viewport ? { viewport: options.viewport } : {})
  });
  if (signal) {
    const abortContext = () => { void closeAmazonContext(context); };
    signal.addEventListener("abort", abortContext, { once: true });
    context.once("close", () => signal.removeEventListener("abort", abortContext));
  }
  try {
    throwIfAborted(signal);
    await applyDeliveryZipCodeSafely(context, options.marketplace, options.zipCode, signal);
    throwIfAborted(signal);
    return context;
  } catch (error) {
    await closeAmazonContext(context);
    throw error;
  }
}

/**
 * When a marketplace+postal combination has just failed, the next jobs keep paying
 * the same setup cost (up to the ZIP setup cap) only to fail again. A per-process
 * cooldown turns a failing location into one warning per window instead of one per
 * keyword job. Set `AMAZON_ZIP_COOLDOWN_MS=0` to always retry.
 */
const zipFailureCooldownUntil = new Map<string, number>();

function zipFailureCooldownMs(): number {
  return intEnv("AMAZON_ZIP_COOLDOWN_MS", 300_000, 0, 86_400_000);
}

/** Clears the per-process ZIP failure cooldown (tests and manual retries). */
export function resetDeliveryZipCooldown(): void {
  zipFailureCooldownUntil.clear();
}

async function applyDeliveryZipCodeSafely(
  context: BrowserContext,
  marketplace: string,
  zipCode?: string | null,
  signal?: AbortSignal
): Promise<void> {
  const target = deliveryZipTarget(marketplace, zipCode);
  const cooldownUntil = zipFailureCooldownUntil.get(target) ?? 0;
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
    throwIfAborted(signal);
    await withTimeout(setDeliveryZipCode(zipPage, marketplace, zipCode), zipSetupTimeoutMs(), "Delivery ZIP setup");
    throwIfAborted(signal);
    verifiedDeliveryTargets.set(context, target);
    zipFailureCooldownUntil.delete(target);
  } catch (error) {
    throwIfAborted(signal);
    const cooldown = zipFailureCooldownMs();
    if (cooldown > 0) {
      zipFailureCooldownUntil.set(target, Date.now() + cooldown);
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
