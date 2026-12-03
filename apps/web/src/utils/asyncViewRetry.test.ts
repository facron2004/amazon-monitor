import { describe, expect, it, vi } from "vitest";
import {
  createAsyncViewRetryPolicy,
  createReloadGate,
  isDynamicImportError,
  type StorageLike,
} from "./asyncViewRetry";

describe("createAsyncViewRetryPolicy", () => {
  it("offers the retry handler for the first failure", () => {
    const policy = createAsyncViewRetryPolicy();
    const retry = vi.fn();

    const handler = policy.onFailure(retry);

    expect(handler).toBe(retry);
    expect(policy.failures).toBe(1);
  });

  it("withdraws the retry handler once the same module failed again", () => {
    const policy = createAsyncViewRetryPolicy();
    const retry = vi.fn();

    policy.onFailure(retry);
    const second = policy.onFailure(retry);

    // null tells the UI to reload the page: retrying the same stale module
    // URL cannot recover.
    expect(second).toBeNull();
    expect(policy.failures).toBe(2);
  });

  it("resets the failure count after a successful load", () => {
    const policy = createAsyncViewRetryPolicy();
    const retry = vi.fn();

    policy.onFailure(retry);
    policy.onSuccess();

    expect(policy.failures).toBe(0);
    expect(policy.onFailure(retry)).toBe(retry);
  });

  it("never offers a retry when maxRetries is zero", () => {
    const policy = createAsyncViewRetryPolicy(0);
    expect(policy.onFailure(vi.fn())).toBeNull();
  });
});

describe("isDynamicImportError", () => {
  it("recognises the chunk failure message of every browser", () => {
    // Chrome / Edge
    expect(isDynamicImportError(new TypeError("Failed to fetch dynamically imported module: http://x/AdsView.vue"))).toBe(true);
    // Safari
    expect(isDynamicImportError(new Error("Importing a module script failed."))).toBe(true);
    // Firefox
    expect(isDynamicImportError(new TypeError("error loading dynamically imported module"))).toBe(true);
    // Vite-style named error
    const chunkLoadError = new Error("Loading chunk 5 failed");
    chunkLoadError.name = "ChunkLoadError";
    expect(isDynamicImportError(chunkLoadError)).toBe(true);
  });

  it("ignores component-level errors, which a reload cannot fix", () => {
    expect(isDynamicImportError(new Error("Cannot read properties of undefined (reading 'kpis')"))).toBe(false);
    expect(isDynamicImportError("Failed to fetch dynamically imported module")).toBe(false);
    expect(isDynamicImportError(null)).toBe(false);
  });
});

function memoryStorage(): StorageLike & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}

describe("createReloadGate", () => {
  it("allows one reload per key inside the window", () => {
    const tryAcquire = createReloadGate({ storage: null, windowMs: 60_000 });

    expect(tryAcquire("ads")).toBe(true);
    expect(tryAcquire("ads")).toBe(false);
    // A different view has its own budget.
    expect(tryAcquire("keyword")).toBe(true);
  });

  it("reopens once the window elapsed", () => {
    let now = 1_000;
    const tryAcquire = createReloadGate({ storage: null, windowMs: 60_000, now: () => now });

    expect(tryAcquire("ads")).toBe(true);
    now += 59_999;
    expect(tryAcquire("ads")).toBe(false);
    now += 1;
    expect(tryAcquire("ads")).toBe(true);
  });

  it("survives a page reload through session storage", () => {
    const storage = memoryStorage();
    let now = 5_000;

    expect(createReloadGate({ storage, now: () => now })("ads")).toBe(true);
    // A fresh gate stands for the reloaded page: the timestamp must persist.
    now += 1_000;
    expect(createReloadGate({ storage, now: () => now })("ads")).toBe(false);
    expect(storage.values.size).toBe(1);
  });

  it("keeps working when storage throws", () => {
    const storage: StorageLike = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    const tryAcquire = createReloadGate({ storage });

    expect(tryAcquire("ads")).toBe(true);
    expect(tryAcquire("ads")).toBe(false);
  });
});
