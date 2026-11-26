import { describe, expect, it, vi } from "vitest";
import { createAsyncViewRetryPolicy } from "./asyncViewRetry";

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
