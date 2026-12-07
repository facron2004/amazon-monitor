import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDebouncedCallback } from "./debounced-callback";

/**
 * `@vueuse/core` 14's `useDebounceFn` returns no cancel handle, so the window
 * `resize` → `resizeKeywordChart()` debounce could still fire after unmount and
 * resize a disposed chart. This helper keeps the timeout id.
 */
describe("debounced callback", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("coalesces rapid calls into one", () => {
    const callback = vi.fn();
    const debounced = createDebouncedCallback(callback, 120);

    debounced.run();
    debounced.run();
    debounced.run();
    expect(callback).not.toHaveBeenCalled();

    vi.advanceTimersByTime(120);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("drops a pending call on cancel", () => {
    const callback = vi.fn();
    const debounced = createDebouncedCallback(callback, 120);

    debounced.run();
    expect(debounced.isPending()).toBe(true);

    debounced.cancel();
    expect(debounced.isPending()).toBe(false);

    vi.advanceTimersByTime(1000);
    expect(callback).not.toHaveBeenCalled();
  });

  it("can be scheduled again after it fired", () => {
    const callback = vi.fn();
    const debounced = createDebouncedCallback(callback, 120);

    debounced.run();
    vi.advanceTimersByTime(120);
    debounced.run();
    vi.advanceTimersByTime(120);

    expect(callback).toHaveBeenCalledTimes(2);
  });
});
