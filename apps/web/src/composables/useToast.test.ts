import { effectScope } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearToasts, useToast } from "./useToast";

/**
 * Toasts are a module-level singleton with two chained `setTimeout`s (fade after
 * 4 s, remove after another 300 ms) that were never tracked. Anything scheduled
 * just before the shell went away kept writing to the module ref afterwards.
 */
describe("toast timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearToasts();
  });

  afterEach(() => {
    clearToasts();
    vi.useRealTimers();
  });

  it("fades the toast out and then removes it", () => {
    const { toasts, showToast } = useToast();
    showToast("采集已完成");

    expect(toasts.value).toHaveLength(1);
    expect(toasts.value[0]?.fadingOut).toBeUndefined();

    vi.advanceTimersByTime(4000);
    expect(toasts.value[0]?.fadingOut).toBe(true);
    expect(toasts.value).toHaveLength(1);

    vi.advanceTimersByTime(300);
    expect(toasts.value).toHaveLength(0);
  });

  it("drops pending timers when the owning scope is disposed", () => {
    const scope = effectScope();
    const toast = scope.run(() => useToast());
    expect(toast).toBeDefined();

    toast!.showToast("登录失败", "danger");
    expect(toast!.toasts.value).toHaveLength(1);

    scope.stop();
    expect(toast!.toasts.value).toHaveLength(0);

    // The cancelled timers must not resurrect or re-filter the list afterwards.
    vi.advanceTimersByTime(5000);
    expect(toast!.toasts.value).toHaveLength(0);
  });

  it("keeps working outside a component scope (render-error path)", () => {
    const { toasts, showToast } = useToast();
    showToast("页面渲染出错", "danger");
    expect(toasts.value).toHaveLength(1);
    vi.advanceTimersByTime(4300);
    expect(toasts.value).toHaveLength(0);
  });
});
