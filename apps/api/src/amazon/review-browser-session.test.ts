import type { Browser, BrowserContext } from "playwright";
import { describe, expect, it, vi } from "vitest";
import {
  withReviewBrowser,
  type ReviewBrowserDeps
} from "./review-collector.js";

function fakeSession() {
  const browser = { isConnected: () => true } as unknown as Browser;
  const context = { close: vi.fn(async () => undefined) } as unknown as BrowserContext;
  const release = vi.fn();
  const acquireBrowser = vi.fn(async () => ({ browser, release }));
  const closeBrowser = vi.fn(async () => undefined);
  const createContext = vi.fn(async () => context);
  const deps: ReviewBrowserDeps = { acquireBrowser, closeBrowser, createContext };
  return { deps, browser, context, release, acquireBrowser, closeBrowser, createContext };
}

const input = { locale: "en_US", acceptLanguage: "en-US", marketplace: "amazon.com" };

describe("withReviewBrowser", () => {
  it("closes the per-target context and releases the warm browser", async () => {
    const session = fakeSession();
    const result = await withReviewBrowser(session.deps, input, {}, async (context) => {
      expect(context).toBe(session.context);
      return "collected";
    });

    expect(result).toBe("collected");
    expect(session.acquireBrowser).toHaveBeenCalledTimes(1);
    expect(session.createContext).toHaveBeenCalledWith(session.browser, input);
    expect(session.context.close).toHaveBeenCalledTimes(1);
    expect(session.release).toHaveBeenCalledTimes(1);
  });

  it("releases the browser when the collection throws", async () => {
    const session = fakeSession();
    await expect(
      withReviewBrowser(session.deps, input, {}, async () => {
        throw new Error("page failed");
      })
    ).rejects.toThrow("page failed");

    expect(session.context.close).toHaveBeenCalledTimes(1);
    expect(session.release).toHaveBeenCalledTimes(1);
  });

  it("releases the browser when creating the context fails", async () => {
    const session = fakeSession();
    session.deps.createContext = vi.fn(async () => {
      throw new Error("context failed");
    });

    await expect(withReviewBrowser(session.deps, input, {}, async () => "unused")).rejects.toThrow(
      "context failed"
    );
    expect(session.release).toHaveBeenCalledTimes(1);
    expect(session.context.close).not.toHaveBeenCalled();
  });

  it("closes the shared browser on abort and still releases the lease once", async () => {
    const session = fakeSession();
    const controller = new AbortController();

    await expect(
      withReviewBrowser(session.deps, input, { signal: controller.signal }, async () => {
        controller.abort();
        return "done";
      })
    ).resolves.toBe("done");

    expect(session.closeBrowser).toHaveBeenCalledTimes(1);
    expect(session.release).toHaveBeenCalledTimes(1);
    controller.abort();
    expect(session.closeBrowser).toHaveBeenCalledTimes(1);
  });

  it("refuses to start when the job is already aborted", async () => {
    const session = fakeSession();
    const controller = new AbortController();
    controller.abort();

    await expect(
      withReviewBrowser(session.deps, input, { signal: controller.signal }, async () => "unused")
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(session.createContext).not.toHaveBeenCalled();
    expect(session.release).toHaveBeenCalledTimes(1);
  });
});
