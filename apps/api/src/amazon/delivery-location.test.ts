import { afterEach, describe, expect, it, vi } from "vitest";
import type { Locator, Page } from "playwright";
import { setDeliveryZipCode, splitPostalCodeParts } from "./delivery-location.js";
import { MarketplaceRedirectError } from "./marketplace-fidelity.js";

describe("delivery-location", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("splits two-part Canadian and Japanese postal codes cleanly", () => {
    expect(splitPostalCodeParts("M5V 2T6")).toEqual(["M5V", "2T6"]);
    expect(splitPostalCodeParts("M5V2T6")).toEqual(["M5V", "2T6"]);
    expect(splitPostalCodeParts("100-0001")).toEqual(["100", "0001"]);
    expect(splitPostalCodeParts("1000001")).toEqual(["100", "0001"]);
    expect(splitPostalCodeParts("10001")).toBeNull();
  });

  it("fails immediately on geo-redirect via assertMarketplaceFidelity before touching location UI", async () => {
    const page = new MockDeliveryPage("https://www.amazon.sg/");
    const trigger = page.define("#nav-global-location-popover-link", { visible: true });

    await expect(setDeliveryZipCode(page as unknown as Page, "amazon.com", "97201")).rejects.toThrow(
      MarketplaceRedirectError
    );
    expect(trigger.click).not.toHaveBeenCalled();
  });

  it("fails immediately when the homepage returns HTTP 429 or 503", async () => {
    const page = new MockDeliveryPage("https://www.amazon.com/", 503);

    await expect(setDeliveryZipCode(page as unknown as Page, "amazon.com", "97201")).rejects.toThrow(
      /HTTP 503/
    );
  });

  it("verifies against the location header only and rejects body false positives like 2000 or Portland", async () => {
    const page = new MockDeliveryPage("https://www.amazon.com/");
    page.define("#nav-global-location-popover-link", {
      visible: true,
      onClick: () => {
        page.define("#GLUXZipUpdateInput", { visible: true });
        page.define('#GLUXZipUpdate input[type="submit"]', {
          visible: true,
          onClick: () => {
            // Location header still shows default Portland 97201 while body mentions 10001.
            page.define("#glow-ingress-line2, #nav-global-location-popover-link", {
              visible: true,
              text: "Portland 97201"
            });
            page.define("body", {
              visible: true,
              text: "Shipping options for 10001 and 2000W ice maker"
            });
          }
        });
      }
    });

    await expect(setDeliveryZipCode(page as unknown as Page, "amazon.com", "10001")).rejects.toThrow(
      /did not apply zip 10001/
    );
  });

  it("fills split postal inputs _0 and _1 and uses localized confirmation buttons", async () => {
    const page = new MockDeliveryPage("https://www.amazon.co.jp/");
    const input0 = page.define("#GLUXZipUpdateInput_0", { visible: false });
    const input1 = page.define("#GLUXZipUpdateInput_1", { visible: false });
    const doneDe = page.define('button:has-text("完了")', { visible: false });

    page.define("#nav-global-location-popover-link", {
      visible: true,
      onClick: () => {
        input0.visible = true;
        input1.visible = true;
        page.define('#GLUXZipUpdate input[type="submit"]', {
          visible: true,
          onClick: () => {
            doneDe.visible = true;
            doneDe.onClick = () => {
              page.define("#glow-ingress-line2, #nav-global-location-popover-link", {
                visible: true,
                text: "お届け先: 100-0001"
              });
            };
          }
        });
      }
    });

    await setDeliveryZipCode(page as unknown as Page, "amazon.co.jp", "100-0001");

    expect(input0.fill.mock.calls.map(([v]) => v)).toEqual(["", "100"]);
    expect(input1.fill.mock.calls.map(([v]) => v)).toEqual(["", "0001"]);
    expect(doneDe.click).toHaveBeenCalledOnce();
  });
});

interface MockLocatorOptions {
  visible?: boolean;
  text?: string;
  onClick?: () => void;
}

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

  constructor(private readonly selector: string, options: MockLocatorOptions = {}) {
    this.visible = options.visible ?? false;
    this.text = options.text ?? "";
    this.onClick = options.onClick;
  }

  first(): Locator {
    return this as unknown as Locator;
  }

  filter(): Locator {
    return this as unknown as Locator;
  }

  async isVisible(): Promise<boolean> {
    return this.visible;
  }

  async innerText(): Promise<string> {
    return this.text;
  }
}

class MockDeliveryPage {
  private readonly locators = new Map<string, MockLocator>();

  constructor(
    private readonly currentUrl: string,
    private readonly statusCode = 200
  ) {}

  readonly goto = vi.fn(async () => ({ status: () => this.statusCode, ok: () => this.statusCode < 400 }));
  readonly waitForLoadState = vi.fn(async () => undefined);
  readonly waitForTimeout = vi.fn(async () => undefined);
  readonly reload = vi.fn(async () => undefined);
  readonly url = () => this.currentUrl;
  readonly locator = vi.fn((selector: string) => this.define(selector));

  define(selector: string, options: MockLocatorOptions = {}): MockLocator {
    const existing = this.locators.get(selector);
    if (existing) {
      if (options.visible !== undefined) existing.visible = options.visible;
      if (options.text !== undefined) existing.text = options.text;
      if (options.onClick !== undefined) existing.onClick = options.onClick;
      return existing;
    }
    const locator = new MockLocator(selector, options);
    this.locators.set(selector, locator);
    return locator;
  }
}
