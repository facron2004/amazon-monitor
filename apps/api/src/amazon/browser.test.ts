import { afterEach, describe, expect, it, vi } from "vitest";
import { chromium, type Browser, type Locator, type Page } from "playwright";
import {
  acquireAmazonBrowser,
  closeSharedAmazonBrowser,
  getBrowserProxyUrl,
  launchAmazonBrowser,
  reportBrowserProxyFailure,
  reportBrowserProxySuccess,
  setDeliveryZipCode
} from "./browser.js";
import { ProxyPool } from "./proxy-pool.js";

describe("setDeliveryZipCode", () => {
  it("tries the next visible location trigger when the first one does not open the editor", async () => {
    const page = createMockPage();
    const firstTrigger = page.define("#nav-global-location-popover-link", { visible: true });
    const secondTrigger = page.define("#glow-ingress-block", {
      visible: true,
      onClick: () => {
        page.define("#GLUXZipUpdateInput", { visible: true });
        page.define('#GLUXZipUpdate input[type="submit"]', {
          visible: true,
          onClick: () => applyZip(page, "10001")
        });
      }
    });
    page.define("#nav-global-location-popover-link, #glow-ingress-block, #nav-global-location-slot", {
      visible: true,
      text: "Deliver to"
    });
    page.define("body", { visible: true, text: "Amazon home page" });

    await setDeliveryZipCode(page as unknown as Page, "amazon.com", "10001");

    expect(firstTrigger.click).toHaveBeenCalledTimes(1);
    expect(secondTrigger.click).toHaveBeenCalledTimes(1);
    expect(filledValues(page.define("#GLUXZipUpdateInput"))).toEqual(["", "10001"]);
  });

  it("uses the select-location fallback when the editor requires an extra step", async () => {
    const page = createMockPage();
    const trigger = page.define("#nav-global-location-popover-link", {
      visible: true,
      onClick: () => {
        page.define('input[data-action-type="SELECT_LOCATION"]', {
          visible: true,
          onClick: () => {
            page.define("#GLUXZipUpdateInput", { visible: true });
            page.define('#GLUXZipUpdate input[type="submit"]', {
              visible: true,
              onClick: () => applyZip(page, "30301")
            });
          }
        });
      }
    });
    const selectLocation = page.define('input[data-action-type="SELECT_LOCATION"]', { visible: false });
    page.define("#nav-global-location-popover-link, #glow-ingress-block, #nav-global-location-slot", {
      visible: true,
      text: "Deliver to"
    });
    page.define("body", { visible: true, text: "Amazon home page" });

    await setDeliveryZipCode(page as unknown as Page, "amazon.com", "30301");

    expect(trigger.click).toHaveBeenCalledTimes(1);
    expect(selectLocation.click).toHaveBeenCalledTimes(1);
    const zipInput = page.define("#GLUXZipUpdateInput");
    expect(filledValues(zipInput)).toEqual(["", "30301"]);
    const waitsBeforeTyping = page.waitForTimeout.mock.calls.filter((_, index) =>
      page.waitForTimeout.mock.invocationCallOrder[index] < zipInput.fill.mock.invocationCallOrder[0]
    );
    expect(waitsBeforeTyping).not.toContainEqual([800]);
  });

  it("types the ZIP without a pointer click so a modal overlay cannot block it", async () => {
    const page = createMockPage();
    const zipInput = page.define("#GLUXZipUpdateInput", { visible: true });
    page.define("input[data-action-type=SELECT_LOCATION]", { visible: false });
    page.define("#nav-global-location-popover-link", { visible: true });
    page.define('#GLUXZipUpdate input[type="submit"]', {
      visible: true,
      onClick: () => applyZip(page, "10001")
    });
    // Amazon's locale/redirect dialog covers the widget and swallows pointer events.
    const overlay = page.define("#redir-modal", { visible: true });
    page.define("#nav-global-location-popover-link, #glow-ingress-block, #nav-global-location-slot", {
      visible: true,
      text: "Deliver to"
    });
    page.define("body", { visible: true, text: "Amazon home page" });

    await setDeliveryZipCode(page as unknown as Page, "amazon.com", "10001");

    // No pointer interaction with the input at all: `fill` focuses it directly.
    expect(zipInput.click).not.toHaveBeenCalled();
    expect(filledValues(zipInput)).toEqual(["", "10001"]);
    // The overlay is still dismissed so later clicks on the page are not intercepted.
    expect(overlay.click).toHaveBeenCalled();
  });

  it("uses visible alternate ZIP controls without waiting on missing selectors", async () => {
    const page = createMockPage();
    const primaryInput = page.define("#GLUXZipUpdateInput");
    const alternateInput = page.define('input[name="glowZipcode"]', { visible: true });
    const laterInput = page.define('input[placeholder*="ZIP"]', { visible: true });
    const primaryApply = page.define('#GLUXZipUpdate input[type="submit"]');
    const alternateApply = page.define('input[aria-labelledby="GLUXZipUpdate-announce"]', {
      visible: true,
      onClick: () => applyZip(page, "10001")
    });
    page.define("#nav-global-location-popover-link", { visible: true });

    await setDeliveryZipCode(page as unknown as Page, "amazon.com", "10001");

    expect(primaryInput.waitFor).not.toHaveBeenCalled();
    expect(primaryApply.waitFor).not.toHaveBeenCalled();
    expect(filledValues(alternateInput)).toEqual(["", "10001"]);
    expect(laterInput.fill).not.toHaveBeenCalled();
    expect(alternateApply.click).toHaveBeenCalledOnce();
  });
});

describe("browser proxy binding and lifecycle", () => {
  afterEach(async () => {
    await closeSharedAmazonBrowser();
    ProxyPool.resetInstance();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("tracks raw proxy identifier per browser via WeakMap, redacts getBrowserProxyUrl, and reports failures/successes", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "http://s1:secret1@gw.proxy:8080,http://s2:secret2@gw.proxy:8080");
    vi.stubEnv("AMAZON_COLLECT_PROXY_MAX_FAILURES", "1");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    ProxyPool.resetInstance();

    const makeFakeBrowser = () => ({
      isConnected: () => true,
      close: vi.fn(async () => undefined),
      on: vi.fn(),
      off: vi.fn()
    }) as unknown as Browser;
    const b1 = makeFakeBrowser();
    const b2 = makeFakeBrowser();
    vi.spyOn(chromium, "launch").mockResolvedValueOnce(b1).mockResolvedValueOnce(b2);

    const launched1 = await launchAmazonBrowser();
    const launched2 = await launchAmazonBrowser();

    expect(getBrowserProxyUrl(launched1)).toBe("http://gw.proxy:8080");
    expect(getBrowserProxyUrl(launched2)).toBe("http://gw.proxy:8080");
    expect((launched1 as unknown as { _proxyUrl?: string })._proxyUrl).toBeUndefined();

    // Failing b2 must leave b1 healthy and cool down only s2.
    reportBrowserProxyFailure(launched2);
    expect(ProxyPool.getInstance().getDiagnostics().activeStaticProxies).toBe(1);
    expect(ProxyPool.getInstance().getDiagnostics().coolingDownStaticProxies).toBe(1);

    // Succeeding b1 keeps s1 healthy, and reporting success on b2 restores it.
    reportBrowserProxySuccess(launched1);
    reportBrowserProxySuccess(launched2);
    expect(ProxyPool.getInstance().getDiagnostics().activeStaticProxies).toBe(2);
  });

  it("reports proxy failure if chromium launch fails across all attempts", async () => {
    vi.stubEnv("AMAZON_COLLECT_PROXIES", "http://user:pw@proxy1:8080");
    vi.stubEnv("AMAZON_COLLECT_PROXY_MAX_FAILURES", "1");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    ProxyPool.resetInstance();

    vi.spyOn(chromium, "launch").mockRejectedValue(new Error("proxy tunnel error"));

    await expect(launchAmazonBrowser()).rejects.toThrow(/Unable to launch Playwright browser/);
    expect(ProxyPool.getInstance().getDiagnostics().activeStaticProxies).toBe(0);
    expect(ProxyPool.getInstance().getDiagnostics().coolingDownStaticProxies).toBe(1);
  });

  it("closes unpooled browsers when closeSharedAmazonBrowser runs", async () => {
    vi.stubEnv("AMAZON_BROWSER_REUSE", "false");
    const closeSpy = vi.fn(async () => undefined);
    const unpooled = {
      isConnected: () => true,
      close: closeSpy,
      on: vi.fn(),
      off: vi.fn()
    } as unknown as Browser;
    vi.spyOn(chromium, "launch").mockResolvedValueOnce(unpooled);

    const lease = await acquireAmazonBrowser();
    expect(lease.browser).toBe(unpooled);

    await closeSharedAmazonBrowser();
    expect(closeSpy).toHaveBeenCalledOnce();
    lease.release();
  });
});

/** Values passed to `fill`, ignoring the per-call options object. */
function filledValues(locator: MockLocator): string[] {
  return (locator.fill.mock.calls as unknown[][]).map(([value]) => String(value));
}

function createMockPage(): MockPage {
  return new MockPage();
}

function applyZip(page: MockPage, zip: string): void {
  page.define("#nav-global-location-popover-link, #glow-ingress-block, #nav-global-location-slot", {
    visible: true,
    text: `Deliver to ${zip}`
  });
  page.define("body", {
    visible: true,
    text: `Deliver to ${zip}\nAmazon home page`
  });
}

type MockLocatorOptions = {
  visible?: boolean;
  text?: string;
  onClick?: () => void;
};

class MockLocator {
  visible: boolean;
  text: string;
  onClick?: () => void;
  readonly click = vi.fn(async () => {
    if (!this.visible) {
      throw new Error(`Locator not visible: ${this.selector}`);
    }
    this.onClick?.();
  });
  readonly fill = vi.fn(async (_value: string) => undefined);
  readonly waitFor = vi.fn(async () => {
    if (!this.visible) {
      throw new Error(`Locator not visible: ${this.selector}`);
    }
  });

  constructor(
    private readonly selector: string,
    onClick?: () => void,
    options: MockLocatorOptions = {}
  ) {
    this.onClick = onClick;
    this.visible = options.visible ?? false;
    this.text = options.text ?? "";
  }

  first(): Locator {
    return this as unknown as Locator;
  }

  async isVisible(): Promise<boolean> {
    return this.visible;
  }

  async innerText(): Promise<string> {
    return this.text;
  }
}

class MockPage {
  private readonly locators = new Map<string, MockLocator>();

  readonly goto = vi.fn(async () => undefined);
  readonly waitForLoadState = vi.fn(async () => undefined);
  readonly waitForTimeout = vi.fn(async () => undefined);
  readonly reload = vi.fn(async () => undefined);

  readonly locator = vi.fn((selector: string) => this.define(selector));

  define(selector: string, options: MockLocatorOptions = {}): MockLocator {
    const existing = this.locators.get(selector);
    if (existing) {
      if (options.visible !== undefined) existing.visible = options.visible;
      if (options.text !== undefined) existing.text = options.text;
      if (options.onClick !== undefined) existing.onClick = options.onClick;
      return existing;
    }
    const locator = new MockLocator(selector, options.onClick, options);
    this.locators.set(selector, locator);
    return locator;
  }
}
