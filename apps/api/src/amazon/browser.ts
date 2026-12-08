import { chromium, type Browser, type Page } from "playwright";
import { createBrowserPool, type BrowserLease } from "./browser-lease.js";
import {
  blockCategoryImages,
  blockCategoryResources,
  blockHeavyResources,
  browserIdleCloseMs,
  browserMaxAgeMs,
  browserMaxUses,
  browserReuseEnabled,
  waitForNetworkIdle
} from "./config.js";
export { setDeliveryZipCode } from "./delivery-location.js";
import { getProxyRawUrl, ProxyPool, redactProxyUrl, type ParsedProxy } from "./proxy-pool.js";

const browserProxyIds = new WeakMap<Browser, string>();
const activeLaunchedBrowsers = new Set<Browser>();

function fallbackProxyIdentifier(proxy: ParsedProxy): string {
  if (!proxy.username && !proxy.password) {
    return proxy.server;
  }
  try {
    const url = new URL(proxy.server);
    if (proxy.username) url.username = encodeURIComponent(proxy.username);
    if (proxy.password) url.password = encodeURIComponent(proxy.password);
    return url.toString().replace(/\/$/, "");
  } catch {
    return proxy.server;
  }
}

export async function launchAmazonBrowser(): Promise<Browser> {
  const proxyPool = ProxyPool.getInstance();
  const proxy = await proxyPool.getProxy();
  const rawProxyId = proxy ? (getProxyRawUrl(proxy) ?? fallbackProxyIdentifier(proxy)) : null;

  const baseOptions: Parameters<typeof chromium.launch>[0] = {
    headless: process.env.PLAYWRIGHT_HEADLESS !== "false",
    args: [
      "--disable-blink-features=AutomationControlled",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--disable-extensions",
      "--no-first-run"
    ],
    proxy: proxy ?? undefined
  };

  const attempts: Array<{ label: string; options: Parameters<typeof chromium.launch>[0] }> = [];
  if (process.env.PLAYWRIGHT_EXECUTABLE_PATH) {
    attempts.push({ label: "configured executable", options: { ...baseOptions, executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } });
  }
  if (process.env.PLAYWRIGHT_BROWSER_CHANNEL) {
    attempts.push({ label: `channel ${process.env.PLAYWRIGHT_BROWSER_CHANNEL}`, options: { ...baseOptions, channel: process.env.PLAYWRIGHT_BROWSER_CHANNEL } });
  }
  attempts.push(
    { label: "bundled chromium", options: baseOptions },
    { label: "chrome channel", options: { ...baseOptions, channel: "chrome" } },
    { label: "msedge channel", options: { ...baseOptions, channel: "msedge" } }
  );
  const errors: string[] = [];
  for (const attempt of attempts) {
    try {
      const browser = await chromium.launch(attempt.options);
      if (rawProxyId) {
        browserProxyIds.set(browser, rawProxyId);
      }
      activeLaunchedBrowsers.add(browser);
      (browser as Partial<Pick<Browser, "on">>).on?.("disconnected", () => {
        activeLaunchedBrowsers.delete(browser);
      });
      return browser;
    } catch (error) {
      errors.push(`${attempt.label}: ${error instanceof Error ? firstErrorLine(error.message) : String(error)}`);
    }
  }
  if (rawProxyId) {
    proxyPool.reportFailure(rawProxyId);
  }
  throw new Error(`Unable to launch Playwright browser. Tried ${errors.join(" | ")}`);
}

/** Report that a collection attempt over this browser's proxy failed or was blocked/redirected. */
export function reportBrowserProxyFailure(browser: Browser): void {
  const proxyId = browserProxyIds.get(browser);
  if (proxyId) {
    ProxyPool.getInstance().reportFailure(proxyId);
  }
}

/** Report that a collection attempt over this browser's proxy succeeded. */
export function reportBrowserProxySuccess(browser: Browser): void {
  const proxyId = browserProxyIds.get(browser);
  if (proxyId) {
    ProxyPool.getInstance().reportSuccess(proxyId);
  }
}

/** Redacted proxy host (`scheme://host[:port]`) bound to `browser`, or `null` if direct. */
export function getBrowserProxyUrl(browser: Browser): string | null {
  const proxyId = browserProxyIds.get(browser);
  return proxyId ? redactProxyUrl(proxyId) : null;
}

const browserPool = createBrowserPool({
  launch: () => launchAmazonBrowser(),
  close: (browser) => closeBrowser(browser),
  reuseEnabled: () => browserReuseEnabled(),
  idleMs: () => browserIdleCloseMs(),
  maxUses: () => browserMaxUses(),
  maxAgeMs: () => browserMaxAgeMs()
});

/**
 * Borrow a browser for one collection job. Without reuse this behaves exactly
 * like `launchAmazonBrowser`, so callers always release through the lease.
 */
export function acquireAmazonBrowser(): Promise<BrowserLease> {
  return browserPool.acquire();
}

/** Reuse counters of the shared browser pool (process lifetime). */
export function amazonBrowserPoolStats(): import("./browser-lease.js").BrowserPoolStats {
  return browserPool.stats();
}

/** Close the warm browser and any active unpooled browsers (shutdown hooks / tests). */
export async function closeSharedAmazonBrowser(): Promise<void> {
  await browserPool.closeShared();
  const remaining = [...activeLaunchedBrowsers];
  activeLaunchedBrowsers.clear();
  for (const browser of remaining) {
    await closeBrowser(browser);
  }
}

export async function closeBrowser(browser: Browser): Promise<void> {
  activeLaunchedBrowsers.delete(browser);
  browserPool.forget(browser);
  await browser.close().catch(() => undefined);
}

export async function installResourceBlocker(page: Page): Promise<void> {
  if (!blockHeavyResources()) {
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

export async function installCategoryResourceBlocker(page: Page): Promise<void> {
  if (!blockCategoryResources()) {
    return;
  }
  await page.route("**/*", (route) => {
    const resourceType = route.request().resourceType();
    if (resourceType === "font" || resourceType === "media" || (resourceType === "image" && blockCategoryImages())) {
      route.abort().catch(() => undefined);
      return;
    }
    route.continue().catch(() => undefined);
  });
}

export async function waitForNetworkIdleIfEnabled(page: Page, timeout: number): Promise<void> {
  if (!waitForNetworkIdle()) {
    return;
  }
  await page.waitForLoadState("networkidle", { timeout }).catch(() => undefined);
}

function firstErrorLine(value: string): string {
  return value.split(/\r?\n/).find((line) => line.trim())?.trim() ?? value;
}
