import { chromium, type BrowserContext } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runDetailPageWorkers } from "./detail-page-workers.js";
import { resetSharedDetailRequestPacer } from "./request-pacer.js";

const origin = "https://detail-fixture.invalid";
const frameOrigin = "https://embedded-fixture.invalid";

afterEach(() => {
  vi.unstubAllEnvs();
  resetSharedDetailRequestPacer();
});

describe("detail page workers", { timeout: 20_000 }, () => {
  it("reuses one tab per lane and clears per-tab state before another product", async () => {
    await withFixtureContext(2, async (context) => {
      const created = vi.spyOn(context, "newPage");
      const items = Array.from({ length: 8 }, (_, index) => `${origin}/product-${index}`);
      let peak = 0;
      const results = await runDetailPageWorkers(context, items, undefined, (url, readPage) =>
        readPage(url, async (page) => {
          peak = Math.max(peak, context.pages().length);
          await page.goto(url);
          return page.locator("#state").innerText();
        })
      );

      expect(results).toEqual(items.map(() => "clean"));
      expect(peak).toBe(2);
      expect(created).toHaveBeenCalledTimes(2);
      expect(context.pages()).toHaveLength(0);
    });
  });

  it("keeps recycling across foreign iframes but opens a new tab after a foreign main-frame navigation, failed read, or failed reset", async () => {
    await withFixtureContext(1, async (context) => {
      const created = vi.spyOn(context, "newPage");
      vi.spyOn(context, "newCDPSession").mockRejectedValueOnce(new Error("Reset unavailable"));
      const paths = ["embedded-iframe", "foreign-main", "failed-read", "failed-reset", "normal", "reused"];
      const results = await runDetailPageWorkers(context, paths, undefined, (path, readPage) =>
        readPage(`${origin}/${path}`, async (page) => {
          await page.goto(`${origin}/${path}`);
          if (path === "foreign-main") {
            await page.goto(`${frameOrigin}/redirect`);
            return "redirected";
          }
          if (path === "failed-read") throw new Error("Fixture read failed");
          return page.locator("#state").innerText();
        }).catch(() => "fallback")
      );

      expect(results).toEqual(["clean", "redirected", "fallback", "clean", "clean", "clean"]);
      expect(created).toHaveBeenCalledTimes(4);
      expect(context.pages()).toHaveLength(0);
    });
  });

  it("closes a reused tab when a detail batch is canceled", async () => {
    await withFixtureContext(1, async (context) => {
      const created = vi.spyOn(context, "newPage");
      const controller = new AbortController();
      const visited: string[] = [];

      const batch = runDetailPageWorkers(context, ["before", "cancel", "after"], controller.signal, (path, readPage) =>
        readPage(`${origin}/${path}`, async (page) => {
          await page.goto(`${origin}/${path}`);
          visited.push(path);
          if (path === "cancel") controller.abort();
          return page.locator("#state").innerText();
        })
      );

      await expect(batch).rejects.toMatchObject({ name: "AbortError" });
      expect(visited).toEqual(["before", "cancel"]);
      expect(created).toHaveBeenCalledOnce();
      expect(context.pages()).toHaveLength(0);
    });
  });
});

async function withFixtureContext(concurrency: number, run: (context: BrowserContext) => Promise<void>): Promise<void> {
  vi.stubEnv("AMAZON_COLLECT_DETAIL_CONCURRENCY", String(concurrency));
  vi.stubEnv("AMAZON_COLLECT_BLOCK_RESOURCES", "false");
  vi.stubEnv("AMAZON_DETAIL_MIN_REQUEST_INTERVAL_MS", "0");
  vi.stubEnv("AMAZON_DETAIL_JITTER_MS", "0");
  resetSharedDetailRequestPacer();
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.addCookies([{ name: "collection", value: "fixture", url: origin }]);
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === frameOrigin) return route.fulfill({ contentType: "text/html", body: "<p>Embedded</p>" });
      if (url.origin !== origin) return route.abort();
      return route.fulfill({
        contentType: "text/html",
        body: `<p id="state"></p>
          <script>
            const priorState = sessionStorage.getItem("product") || window.name || history.length > 2 || document.referrer;
            document.getElementById("state").textContent = priorState || !document.cookie.includes("collection=fixture")
              ? "contaminated" : "clean";
            sessionStorage.setItem("product", location.pathname);
            window.name = location.pathname;
            window.addEventListener("pagehide", () => sessionStorage.setItem("product", "unloaded"));
          </script>
          ${url.pathname === "/embedded-iframe" ? `<iframe src="${frameOrigin}/embed"></iframe>` : ""}`
      });
    });
    await run(context);
  } finally {
    await browser.close();
  }
}
