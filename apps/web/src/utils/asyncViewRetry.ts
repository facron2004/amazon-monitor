/**
 * Retry policy for asynchronously loaded views.
 *
 * A dynamic import can fail because the module URL itself went stale (dev
 * server HMR invalidation, dependency re-optimisation). Retrying that exact
 * URL cannot recover, so the policy hands out the retry handler only for the
 * first failure; every later failure returns null, which lets the UI fall
 * back to a full page reload that rebuilds the module graph from the current
 * URLs.
 */
export interface AsyncViewRetryPolicy {
  /**
   * Register a loader failure.
   * Returns the handler the UI should offer, or null when the UI should
   * reload the page instead.
   */
  onFailure(retry: () => void): (() => void) | null;
  /** Reset the policy after the view loaded successfully. */
  onSuccess(): void;
  /** Number of failures seen since the last success. */
  readonly failures: number;
}

export function createAsyncViewRetryPolicy(maxRetries = 1): AsyncViewRetryPolicy {
  let failures = 0;
  return {
    onFailure(retry: () => void): (() => void) | null {
      failures += 1;
      if (failures > maxRetries) {
        return null;
      }
      return retry;
    },
    onSuccess(): void {
      failures = 0;
    },
    get failures(): number {
      return failures;
    }
  };
}
