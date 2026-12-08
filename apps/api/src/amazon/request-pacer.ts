import { abortableDelay, abortableWait, throwIfAborted } from "./abort.js";
import {
  categoryBlockPenaltyMs,
  categoryJitterMs,
  categoryMinRequestIntervalMs,
  detailBlockPenaltyMs,
  detailJitterMs,
  detailMinRequestIntervalMs,
  retryJitterRatio,
  reviewBlockPenaltyMs,
  reviewJitterMs,
  reviewMinRequestIntervalMs,
  searchBlockPenaltyMs,
  searchJitterMs,
  searchMinRequestIntervalMs
} from "./config.js";

export interface RequestPacerOptions {
  /** Minimum spacing between two navigations. */
  minIntervalMs?: () => number;
  /** Upper bound of the random jitter added to each slot. */
  jitterMs?: () => number;
  /** Base adaptive pause applied to future slots after a block is detected. */
  blockPenaltyMs?: () => number;
  /** Optional ceiling for exponential block backoff (defaults to 8x blockPenaltyMs). */
  maxBlockPenaltyMs?: () => number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface RequestPacerDiagnostics {
  minIntervalMs: number;
  jitterMs: number;
  blockPenaltyMs: number;
  consecutiveBlocks: number;
  cooldownRemainingMs: number;
}

const MAX_BACKOFF_EXPONENT = 10;
const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

/**
 * Shared request pacer for Amazon navigation surfaces (search, category, detail, review).
 *
 * Serializes slot reservations through a promise chain so concurrent lanes wait
 * at least `minIntervalMs` apart with bounded random jitter, and supports
 * capped exponential backoff on block/throttle signals.
 */
export class RequestPacer {
  private readonly minIntervalMs: () => number;
  private readonly jitterMs: () => number;
  private readonly blockPenaltyMs: () => number;
  private readonly maxBlockPenaltyMs?: () => number;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private readonly random: () => number;

  private nextSlotAt = 0;
  private blockedUntil = 0;
  private consecutiveBlocks = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(options: RequestPacerOptions = {}) {
    this.minIntervalMs = options.minIntervalMs ?? searchMinRequestIntervalMs;
    this.jitterMs = options.jitterMs ?? searchJitterMs;
    this.blockPenaltyMs = options.blockPenaltyMs ?? searchBlockPenaltyMs;
    this.maxBlockPenaltyMs = options.maxBlockPenaltyMs;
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
      const jitterLimit = Math.max(0, this.jitterMs());
      const jitter = jitterLimit > 0 ? Math.floor(this.random() * jitterLimit) : 0;
      const minInterval = Math.max(0, this.minIntervalMs());
      const slotAt = Math.max(this.nextSlotAt, now) + jitter;
      const nextSlotAt = slotAt + minInterval;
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
   * Adaptive slow-down after a block or throttle response is detected.
   * Escalates exponentially across consecutive blocks (capped) and honours
   * an explicit Retry-After hint when longer.
   */
  public noteBlock(retryAfterMs?: number): void {
    this.consecutiveBlocks += 1;
    const basePenalty = Math.max(0, this.blockPenaltyMs());
    const multiplier = 2 ** Math.min(this.consecutiveBlocks - 1, MAX_BACKOFF_EXPONENT);
    const cap = this.maxBlockPenaltyMs
      ? Math.max(basePenalty, this.maxBlockPenaltyMs())
      : basePenalty * 8;
    const escalated = Math.min(cap, basePenalty * multiplier);
    const explicit =
      retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? Math.min(MAX_RETRY_AFTER_MS, Math.round(retryAfterMs))
        : 0;
    const penalty = Math.max(escalated, explicit);
    const target = this.now() + penalty;
    this.blockedUntil = Math.max(this.blockedUntil, target);
    this.nextSlotAt = Math.max(this.nextSlotAt, target);
  }

  /** Reset consecutive block escalation once a request succeeds cleanly. */
  public recordSuccess(): void {
    this.consecutiveBlocks = 0;
    this.blockedUntil = 0;
  }

  /** Remaining adaptive block cooldown in milliseconds (0 when not blocked). */
  public cooldownRemainingMs(): number {
    return Math.max(0, this.blockedUntil - this.now());
  }

  /** Snapshot of current pacing intervals and block state for diagnostics. */
  public getDiagnostics(): RequestPacerDiagnostics {
    return {
      minIntervalMs: Math.max(0, this.minIntervalMs()),
      jitterMs: Math.max(0, this.jitterMs()),
      blockPenaltyMs: Math.max(0, this.blockPenaltyMs()),
      consecutiveBlocks: this.consecutiveBlocks,
      cooldownRemainingMs: this.cooldownRemainingMs()
    };
  }
}

/**
 * Apply symmetric fractional jitter (± `jitterRatio`) around `baseMs`.
 */
export function jitteredDelayMs(
  baseMs: number,
  jitterRatio: number = retryJitterRatio(),
  random: () => number = Math.random
): number {
  if (!Number.isFinite(baseMs) || baseMs <= 0) {
    return 0;
  }
  const clampedRatio = Number.isFinite(jitterRatio) ? Math.min(1, Math.max(0, jitterRatio)) : 0;
  if (clampedRatio === 0) {
    return Math.round(baseMs);
  }
  const factor = 1 - clampedRatio + random() * 2 * clampedRatio;
  return Math.max(0, Math.round(baseMs * factor));
}

let sharedSearchPacer: RequestPacer | null = null;
let sharedCategoryPacer: RequestPacer | null = null;
let sharedDetailPacer: RequestPacer | null = null;
let reviewPacerDiagnosticsProvider: (() => RequestPacerDiagnostics) | null = null;

export function sharedSearchRequestPacer(): RequestPacer {
  if (!sharedSearchPacer) {
    sharedSearchPacer = new RequestPacer({
      minIntervalMs: searchMinRequestIntervalMs,
      jitterMs: searchJitterMs,
      blockPenaltyMs: searchBlockPenaltyMs
    });
  }
  return sharedSearchPacer;
}

export function resetSharedSearchRequestPacer(): void {
  sharedSearchPacer = null;
}

export function sharedCategoryRequestPacer(): RequestPacer {
  if (!sharedCategoryPacer) {
    sharedCategoryPacer = new RequestPacer({
      minIntervalMs: categoryMinRequestIntervalMs,
      jitterMs: categoryJitterMs,
      blockPenaltyMs: categoryBlockPenaltyMs
    });
  }
  return sharedCategoryPacer;
}

export function resetSharedCategoryRequestPacer(): void {
  sharedCategoryPacer = null;
}

export function sharedDetailRequestPacer(): RequestPacer {
  if (!sharedDetailPacer) {
    sharedDetailPacer = new RequestPacer({
      minIntervalMs: detailMinRequestIntervalMs,
      jitterMs: detailJitterMs,
      blockPenaltyMs: detailBlockPenaltyMs
    });
  }
  return sharedDetailPacer;
}

export function resetSharedDetailRequestPacer(): void {
  sharedDetailPacer = null;
}

/** Internal hook used by `review-rate-limiter.ts` so `getCollectorPacerDiagnostics()` stays cycle-free. */
export function registerReviewPacerDiagnostics(provider: (() => RequestPacerDiagnostics) | null): void {
  reviewPacerDiagnosticsProvider = provider;
}

export function getCollectorPacerDiagnostics(): Record<"search" | "category" | "detail" | "review", RequestPacerDiagnostics> {
  return {
    search: sharedSearchRequestPacer().getDiagnostics(),
    category: sharedCategoryRequestPacer().getDiagnostics(),
    detail: sharedDetailRequestPacer().getDiagnostics(),
    review: reviewPacerDiagnosticsProvider
      ? reviewPacerDiagnosticsProvider()
      : {
          minIntervalMs: Math.max(0, reviewMinRequestIntervalMs()),
          jitterMs: Math.max(0, reviewJitterMs()),
          blockPenaltyMs: Math.max(0, reviewBlockPenaltyMs()),
          consecutiveBlocks: 0,
          cooldownRemainingMs: 0
        }
  };
}
