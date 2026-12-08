import { reviewBlockPenaltyMs, reviewJitterMs, reviewMinRequestIntervalMs } from "./config.js";
import {
  registerReviewPacerDiagnostics,
  RequestPacer,
  type RequestPacerDiagnostics,
  type RequestPacerOptions
} from "./request-pacer.js";

export type ReviewPacerOptions = RequestPacerOptions;
export type ReviewPacerDiagnostics = RequestPacerDiagnostics;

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
export class ReviewRequestPacer extends RequestPacer {
  constructor(options: ReviewPacerOptions = {}) {
    super({
      ...options,
      minIntervalMs: options.minIntervalMs ?? reviewMinRequestIntervalMs,
      jitterMs: options.jitterMs ?? reviewJitterMs,
      blockPenaltyMs: options.blockPenaltyMs ?? reviewBlockPenaltyMs
    });
  }
}

let sharedPacer: ReviewRequestPacer | null = null;

export function sharedReviewRequestPacer(): ReviewRequestPacer {
  if (!sharedPacer) {
    const pacer = new ReviewRequestPacer();
    sharedPacer = pacer;
    registerReviewPacerDiagnostics(() => pacer.getDiagnostics());
  }
  return sharedPacer;
}

/** Test hook: drop the singleton so a fresh pacer (and clock) is used. */
export function resetSharedReviewRequestPacer(): void {
  sharedPacer = null;
  registerReviewPacerDiagnostics(null);
}
