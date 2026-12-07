import type { Browser, BrowserContext } from "playwright";
import { describe, expect, it, vi } from "vitest";
import {
  withReviewBrowser,
  type ReviewBrowserDeps
} from "./review-collector.js";

function fakeSession() {
  const closeBrowser = vi.fn(async () => undefined);
  const browser = { isConnected: () => true, close: closeBrowser } as unknown as Browser;
  const context = { close: vi.fn(async () => undefined) } as unknown as BrowserContext;
  const release = vi.fn();
  const acquireBrowser = vi.fn(async () => ({ browser, release }));
  const createContext = vi.fn(async () => context);
  const deps: ReviewBrowserDeps = { acquireBrowser, createContext };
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
    expect(session.createContext).toHaveBeenCalledWith(session.browser, input, undefined);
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

  it("closes the review context on abort and releases the lease once", async () => {
    const session = fakeSession();
    const controller = new AbortController();

    await expect(
      withReviewBrowser(session.deps, input, { signal: controller.signal }, async () => {
        controller.abort();
        return "done";
      })
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(session.createContext).toHaveBeenCalledWith(session.browser, input, controller.signal);
    expect(session.context.close).toHaveBeenCalledTimes(1);
    expect(session.closeBrowser).not.toHaveBeenCalled();
    expect(session.release).toHaveBeenCalledTimes(1);
  });

  it("releases a lease acquired after cancellation without opening a context", async () => {
    const session = fakeSession();
    const controller = new AbortController();
    session.acquireBrowser.mockImplementationOnce(async () => {
      controller.abort();
      return { browser: session.browser, release: session.release };
    });

    await expect(withReviewBrowser(session.deps, input, { signal: controller.signal }, async () => "unused"))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(session.createContext).not.toHaveBeenCalled();
    expect(session.release).toHaveBeenCalledOnce();
  });

  it("refuses to start when the job is already aborted", async () => {
    const session = fakeSession();
    const controller = new AbortController();
    controller.abort();

    await expect(
      withReviewBrowser(session.deps, input, { signal: controller.signal }, async () => "unused")
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(session.acquireBrowser).not.toHaveBeenCalled();
    expect(session.createContext).not.toHaveBeenCalled();
    expect(session.release).not.toHaveBeenCalled();
  });
});
