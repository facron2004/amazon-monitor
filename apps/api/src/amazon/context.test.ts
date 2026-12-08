import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./browser.js", () => ({
  setDeliveryZipCode: vi.fn(async () => undefined),
  getBrowserProxyUrl: vi.fn((browser: { _testProxy?: string }) => browser._testProxy ?? null)
}));

import type { Browser, BrowserContext } from "playwright";
import { setDeliveryZipCode } from "./browser.js";
import {
  createAmazonContext,
  deliveryZipTarget,
  hasVerifiedDeliveryZip,
  isDeliveryZipInCooldown,
  markDeliveryZipVerified,
  marketplaceCurrency,
  resetDeliveryZipCooldown
} from "./context.js";

describe("amazon context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(setDeliveryZipCode).mockResolvedValue(undefined);
    resetDeliveryZipCooldown();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("creates a browser context with shared defaults and applies the delivery zip code", async () => {
    const zipPage = { close: vi.fn(async () => undefined) };
    const context = {
      newPage: vi.fn(async () => zipPage)
    } as unknown as BrowserContext;
    const browser = {
      newContext: vi.fn(async () => context)
    } as unknown as Browser;

    const result = await createAmazonContext(browser, {
      locale: "en-US",
      acceptLanguage: "en-US,en;q=0.9",
      marketplace: "amazon.com",
      zipCode: "97201",
      viewport: { width: 1440, height: 900 }
    });

    expect(result).toBe(context);
    expect(hasVerifiedDeliveryZip(result, deliveryZipTarget("www.amazon.com", "97201"))).toBe(true);
    expect(hasVerifiedDeliveryZip(result, deliveryZipTarget("amazon.com", "30301"))).toBe(false);
    expect(hasVerifiedDeliveryZip(result, deliveryZipTarget("amazon.ca", "97201"))).toBe(false);
    expect(browser.newContext).toHaveBeenCalledWith(
      expect.objectContaining({
        locale: "en-US",
        timezoneId: "America/New_York",
        userAgent: expect.stringContaining("Mozilla/5.0"),
        extraHTTPHeaders: { "Accept-Language": "en-US,en;q=0.9" },
        viewport: { width: 1440, height: 900 }
      })
    );
    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(setDeliveryZipCode).toHaveBeenCalledWith(zipPage, "amazon.com", "97201");
    expect(zipPage.close).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["US", "www.amazon.com", "America/New_York"],
    ["UK", "www.amazon.co.uk", "Europe/London"],
    ["DE", "www.amazon.de", "Europe/Berlin"],
    ["JP", "www.amazon.co.jp", "Asia/Tokyo"],
    ["CA", "www.amazon.ca", "America/Toronto"],
    ["AU", "www.amazon.com.au", "Australia/Sydney"],
    ["FR", "www.amazon.fr", "Europe/Paris"],
    ["IT", "www.amazon.it", "Europe/Rome"],
    ["ES", "www.amazon.es", "Europe/Madrid"]
  ])("resolves timezone %s (%s) to %s", async (_label, host, expectedTz) => {
    const zipPage = { close: vi.fn(async () => undefined) };
    const context = { newPage: vi.fn(async () => zipPage) } as unknown as BrowserContext;
    const browser = { newContext: vi.fn(async () => context) } as unknown as Browser;

    await createAmazonContext(browser, {
      locale: "en-US",
      acceptLanguage: "en-US,en;q=0.9",
      marketplace: host
    });

    expect(browser.newContext).toHaveBeenCalledWith(
      expect.objectContaining({ timezoneId: expectedTz })
    );
  });

  it("returns the context even when delivery zip setup fails", async () => {
    const zipPage = { close: vi.fn(async () => undefined) };
    const context = {
      newPage: vi.fn(async () => zipPage)
    } as unknown as BrowserContext;
    const browser = {
      newContext: vi.fn(async () => context)
    } as unknown as Browser;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.mocked(setDeliveryZipCode).mockRejectedValueOnce(new Error("zip failed"));

    const result = await createAmazonContext(browser, {
      locale: "en-US",
      acceptLanguage: "en-US,en;q=0.9",
      marketplace: "amazon.com"
    });

    expect(result).toBe(context);
    expect(hasVerifiedDeliveryZip(result, deliveryZipTarget("amazon.com"))).toBe(false);
    // The warning must name the consequence (wrong market) and stay one line.
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("was NOT applied"));
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("zip failed"));
    expect(zipPage.close).toHaveBeenCalledTimes(1);
    warning.mockRestore();
  });

  it("skips repeated delivery-ZIP attempts while the failure cooldown is active", async () => {
    vi.stubEnv("AMAZON_ZIP_COOLDOWN_MS", "60000");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const makeBrowser = () => {
      const zipPage = { close: vi.fn(async () => undefined) };
      const context = { newPage: vi.fn(async () => zipPage) } as unknown as BrowserContext;
      return { newPage: vi.fn(() => zipPage), browser: { newContext: vi.fn(async () => context) } as unknown as Browser };
    };
    vi.mocked(setDeliveryZipCode).mockRejectedValue(new Error("editor did not open"));
    const first = makeBrowser();
    const second = makeBrowser();

    await createAmazonContext(first.browser, { locale: "de-DE", acceptLanguage: "de-DE", marketplace: "amazon.de" });
    await createAmazonContext(second.browser, { locale: "de-DE", acceptLanguage: "de-DE", marketplace: "amazon.de" });

    // Second job does not pay the (up to 25s) setup cost again.
    expect(setDeliveryZipCode).toHaveBeenCalledTimes(1);
    expect(second.newPage).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("skipped: recent attempt failed"));
    warning.mockRestore();
  });

  it("retries another site immediately and retries everything when the cooldown is disabled", async () => {
    vi.stubEnv("AMAZON_ZIP_COOLDOWN_MS", "60000");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const makeBrowser = () => {
      const zipPage = { close: vi.fn(async () => undefined) };
      const context = { newPage: vi.fn(async () => zipPage) } as unknown as BrowserContext;
      return { browser: { newContext: vi.fn(async () => context) } as unknown as Browser };
    };
    vi.mocked(setDeliveryZipCode).mockRejectedValue(new Error("editor did not open"));

    await createAmazonContext(makeBrowser().browser, { locale: "de-DE", acceptLanguage: "de-DE", marketplace: "amazon.de" });
    await createAmazonContext(makeBrowser().browser, { locale: "fr-FR", acceptLanguage: "fr-FR", marketplace: "amazon.fr" });
    expect(setDeliveryZipCode).toHaveBeenCalledTimes(2);

    vi.stubEnv("AMAZON_ZIP_COOLDOWN_MS", "0");
    resetDeliveryZipCooldown();
    await createAmazonContext(makeBrowser().browser, { locale: "de-DE", acceptLanguage: "de-DE", marketplace: "amazon.de" });
    await createAmazonContext(makeBrowser().browser, { locale: "de-DE", acceptLanguage: "de-DE", marketplace: "amazon.de" });
    expect(setDeliveryZipCode).toHaveBeenCalledTimes(4);
    warning.mockRestore();
  });

  it("maps each marketplace to the currency preference cookie", () => {
    expect(marketplaceCurrency("amazon.com")).toBe("USD");
    expect(marketplaceCurrency("www.amazon.ca")).toBe("CAD");
    expect(marketplaceCurrency("AU")).toBe("AUD");
    expect(marketplaceCurrency("amazon.co.uk")).toBe("GBP");
    expect(marketplaceCurrency("www.amazon.co.jp")).toBe("JPY");
    expect(marketplaceCurrency("FR")).toBe("EUR");
    expect(marketplaceCurrency("www.amazon.es")).toBe("EUR");
    expect(marketplaceCurrency("www.amazon.com.mx")).toBe("MXN");
    expect(marketplaceCurrency("www.amazon.sg")).toBe("SGD");
    expect(marketplaceCurrency("www.amazon.nl")).toBe("EUR");
    expect(marketplaceCurrency("not-a-marketplace")).toBeNull();
  });

  it("aligns UA major version with browser.version(), resolves extended timezones, and supports skipDeliveryZip/initialCookies", async () => {
    const addCookies = vi.fn(async () => undefined);
    const zipPage = { close: vi.fn(async () => undefined), route: vi.fn(async () => undefined) };
    const context = {
      newPage: vi.fn(async () => zipPage),
      addCookies
    } as unknown as BrowserContext;
    const browser = {
      version: () => "135.0.7049.42",
      newContext: vi.fn(async () => context)
    } as unknown as Browser;

    const initialCookies = [{ name: "i18n-prefs", value: "MXN", domain: ".amazon.com.mx", path: "/" }];
    const result = await createAmazonContext(browser, {
      locale: "es-MX",
      acceptLanguage: "es-MX,es;q=0.9,en;q=0.8",
      marketplace: "www.amazon.com.mx",
      skipDeliveryZip: true,
      initialCookies
    });

    expect(result).toBe(context);
    expect(browser.newContext).toHaveBeenCalledWith(
      expect.objectContaining({
        timezoneId: "America/Mexico_City",
        userAgent: expect.stringContaining("Chrome/135.0.0.0")
      })
    );
    expect(addCookies).toHaveBeenCalledWith(initialCookies);
    expect(context.newPage).not.toHaveBeenCalled();
    expect(setDeliveryZipCode).not.toHaveBeenCalled();
  });

  it("scopes ZIP failure cooldowns per proxy and supports markDeliveryZipVerified/isDeliveryZipInCooldown", async () => {
    vi.stubEnv("AMAZON_ZIP_COOLDOWN_MS", "60000");
    vi.stubEnv("AMAZON_COLLECT_BLOCK_RESOURCES", "true");
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const makeBrowser = (proxy: string) => {
      const zipPage = { close: vi.fn(async () => undefined), route: vi.fn(async () => undefined) };
      const context = { newPage: vi.fn(async () => zipPage) } as unknown as BrowserContext;
      return {
        zipPage,
        browser: { _testProxy: proxy, newContext: vi.fn(async () => context) } as unknown as Browser
      };
    };

    vi.mocked(setDeliveryZipCode).mockRejectedValueOnce(new Error("zip failed on p1"));
    const b1 = makeBrowser("http://p1:8080");
    const ctx1 = await createAmazonContext(b1.browser, {
      locale: "de-DE",
      acceptLanguage: "de-DE,de;q=0.9,en;q=0.8",
      marketplace: "amazon.de"
    });
    expect(b1.zipPage.route).toHaveBeenCalledOnce();
    expect(isDeliveryZipInCooldown("amazon.de", undefined, b1.browser)).toBe(true);

    // Different proxy b2 is NOT poisoned by b1's cooldown.
    const b2 = makeBrowser("http://p2:8080");
    expect(isDeliveryZipInCooldown("amazon.de", undefined, b2.browser)).toBe(false);
    const ctx2 = await createAmazonContext(b2.browser, {
      locale: "de-DE",
      acceptLanguage: "de-DE,de;q=0.9,en;q=0.8",
      marketplace: "amazon.de"
    });
    expect(hasVerifiedDeliveryZip(ctx2, deliveryZipTarget("amazon.de"))).toBe(true);

    markDeliveryZipVerified(ctx1, deliveryZipTarget("amazon.de"));
    expect(hasVerifiedDeliveryZip(ctx1, deliveryZipTarget("amazon.de"))).toBe(true);
    expect(isDeliveryZipInCooldown("amazon.de", undefined, b1.browser)).toBe(false);
    warning.mockRestore();
  });
});
