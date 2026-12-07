import { abortableDelay, abortableWait, throwIfAborted } from "./abort.js";
import { reviewBlockPenaltyMs, reviewJitterMs, reviewMinRequestIntervalMs } from "./config.js";

export interface ReviewPacerOptions {
  /** Minimum spacing between two review page navigations. */
  minIntervalMs?: () => number;
  /** Upper bound of the random jitter added to each slot. */
  jitterMs?: () => number;
  /** Adaptive pause applied to all future slots after a block is detected. */
  blockPenaltyMs?: () => number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/**
 * Process-wide request pacer for Amazon review pages (风控层).
 *
 * Review pages are the most sensitive surface this project visits — a
 * burst of review-list navigations is the fastest way to a CAPTCHA. Every
 * review page load in the process (across worker lanes and collectors)
 * goes through waitForSlot, which reserves monotonic slots spaced at least
 * minIntervalMs apart, each with its own random jitter so the cadence never
 * looks machine-regular.
 */
export class ReviewRequestPacer {
  private readonly minIntervalMs: () => number;
  private readonly jitterMs: () => number;
  private readonly blockPenaltyMs: () => number;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly random: () => number;

  private nextSlotAt = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(options: ReviewPacerOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? reviewMinRequestIntervalMs;
    this.jitterMs = options.jitterMs ?? reviewJitterMs;
    this.blockPenaltyMs = options.blockPenaltyMs ?? reviewBlockPenaltyMs;
    this.now = options.now ?? Date.now;
    const sleep = options.sleep;
    this.sleep = sleep ? (ms, signal) => abortableWait(sleep(ms), signal) : abortableDelay;
    this.random = options.random ?? Math.random;
  }

  /**
   * Wait for the next navigation slot. Reservations are serialized through a
   * promise chain so concurrent callers get distinct, ordered slots.
   */
  public async waitForSlot(signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const reserve = async (): Promise<void> => {
      throwIfAborted(signal);
      const now = this.now();
      const jitterLimit = this.jitterMs();
      const jitter = jitterLimit > 0 ? Math.floor(this.random() * jitterLimit) : 0;
      const slotAt = Math.max(this.nextSlotAt, now) + jitter;
      const nextSlotAt = slotAt + this.minIntervalMs();
      const waitMs = Math.max(0, slotAt - this.now());
      if (waitMs > 0) {
        await this.sleep(waitMs, signal);
        throwIfAborted(signal);
      }
      // A cancelled wait never claims a slot. Preserve any block penalty added while waiting.
      this.nextSlotAt = Math.max(this.nextSlotAt, nextSlotAt);
    };
    this.chain = this.chain.then(reserve, reserve);
    return abortableWait(this.chain, signal);
  }

  /**
   * Adaptive slow-down after a block was detected. Pushes every future slot
   * out so the process keeps a low profile instead of resuming the normal
   * cadence right away. Repeated blocks extend the pause monotonically.
   */
  public noteBlock(): void {
    this.nextSlotAt = Math.max(this.nextSlotAt, this.now() + this.blockPenaltyMs());
  }
}

let sharedPacer: ReviewRequestPacer | null = null;

export function sharedReviewRequestPacer(): ReviewRequestPacer {
  if (!sharedPacer) {
    sharedPacer = new ReviewRequestPacer();
  }
  return sharedPacer;
}

/** Test hook: drop the singleton so a fresh pacer (and clock) is used. */
export function resetSharedReviewRequestPacer(): void {
  sharedPacer = null;
}
