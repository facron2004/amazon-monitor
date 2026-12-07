/**
 * Retry loop for pushing the saved model connection into a not-yet-ready agent
 * child process.
 *
 * `main.ts` starts the agent process asynchronously, so for a few seconds the
 * status is not `running` and the connection push must be retried. That loop used
 * to live inline with a fixed 20 × 500 ms budget and no way to stop it, which
 * kept the Electron main process awake for ~10 s after the user quit. Extracting
 * it makes the policy testable and gives `before-quit` a cancellation hook.
 */
export interface AgentConnectionRetryOptions {
  /** Total number of attempts, including the first one. */
  attempts: number;
  /** Delay between attempts. */
  delayMs: number;
  /**
   * Runs one attempt. Return `true` when the connection is settled (nothing left
   * to retry), `false` to retry later.
   */
  attempt: (attemptIndex: number) => Promise<boolean>;
  /** Checked before every attempt and before every sleep; `true` aborts the loop. */
  shouldCancel?: () => boolean;
  /** Injectable for tests. */
  sleep?: (durationMs: number) => Promise<void>;
}

export type AgentConnectionRetryOutcome = "settled" | "cancelled" | "exhausted";

const defaultSleep = (durationMs: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, durationMs));

export async function retryAgentConnectionSync(
  options: AgentConnectionRetryOptions
): Promise<AgentConnectionRetryOutcome> {
  const sleep = options.sleep ?? defaultSleep;
  for (let attemptIndex = 0; attemptIndex < options.attempts; attemptIndex += 1) {
    if (options.shouldCancel?.()) return "cancelled";
    await sleep(options.delayMs);
    if (options.shouldCancel?.()) return "cancelled";
    try {
      if (await options.attempt(attemptIndex)) return "settled";
    } catch {
      // A failed push is retried; the caller logs per-attempt detail if needed.
    }
  }
  return options.shouldCancel?.() ? "cancelled" : "exhausted";
}
