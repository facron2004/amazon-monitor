/**
 * Debounce with an explicit `cancel()`.
 *
 * `@vueuse/core` 14's `useDebounceFn` returns a plain promisified function — it
 * exposes no handle to the pending timeout, so a debounced callback scheduled
 * just before unmount still fires afterwards. That is exactly what happened to
 * the window `resize` → `resizeKeywordChart()` path: the callback ran once
 * against a disposed ECharts instance. Keeping the timeout id here lets the
 * owner drop a pending call on unmount.
 */
export interface DebouncedCallback {
  /** (Re)schedule `callback`; a pending call is replaced. */
  run(): void;
  /** Drop a pending call so the callback can never fire. */
  cancel(): void;
  /** True while a call is scheduled. */
  isPending(): boolean;
}

export function createDebouncedCallback(callback: () => void, delayMs: number): DebouncedCallback {
  let timer: ReturnType<typeof setTimeout> | null = null;

  function cancel(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return {
    run(): void {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        callback();
      }, delayMs);
    },
    cancel,
    isPending: () => timer !== null
  };
}
