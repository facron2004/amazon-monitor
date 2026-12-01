export interface AbortableCollectOptions {
  signal?: AbortSignal;
  /** Receives the phase split of the finished job (list vs detail work). */
  onPhaseStats?: (stats: import("./types.js").CollectionPhaseStats) => void;
  /** Per-ASIN detail retry memory (skips pages that keep failing). */
  detailRetry?: import("./detail-retry.js").DetailRetryHooks;
  /** Revisit product detail pages even when this worker already cached them for the date. */
  forceRefresh?: boolean;
  /**
   * Epoch ms after which the collector stops starting new crawl work and
   * returns what it has. Stays `undefined` for CLI runs that have no worker
   * deadline. See `amazon/deadline.ts`.
   */
  deadlineAt?: number;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

export function abortableDelay(ms: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(done, ms);
    const onAbort = () => {
      clearTimeout(timeout);
      reject(new DOMException("Aborted", "AbortError"));
    };
    function done() {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function abortableWait<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  throwIfAborted(signal);
  if (!signal) {
    return work;
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", onAbort);
    });
  });
}

export function abortErrorIfSignaled(signal?: AbortSignal): DOMException | null {
  return signal?.aborted ? new DOMException("Aborted", "AbortError") : null;
}
