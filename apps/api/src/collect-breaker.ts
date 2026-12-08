import {
  collectBlockCooldownMs,
  collectBreakerPauseMs,
  collectBreakerThreshold
} from "./amazon/config.js";

const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

export interface CollectionBreakerState {
  taskType: string;
  marketplace: string;
  consecutiveBlocks: number;
  pausedUntil: string | null;
  pausedForMs: number;
}

export interface RecordCollectionBlockedOptions {
  retryAfterMs?: number;
  threshold?: number;
  pauseMs?: number;
  cooldownMs?: number;
  now?: number;
}

interface BreakerEntry {
  taskType: string;
  marketplace: string;
  consecutiveBlocks: number;
  pausedUntilMs: number;
}

const breakers = new Map<string, BreakerEntry>();

function normalizeMarketplaceKey(marketplace: string): string {
  const cleaned = marketplace
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/[/?#].*$/, "");
  return cleaned || "unknown";
}

function breakerKey(taskType: string, marketplace: string): string {
  return `${taskType.trim()}::${normalizeMarketplaceKey(marketplace)}`;
}

/**
 * Remaining circuit-breaker pause duration in milliseconds for one
 * `(taskType, marketplace)` lane, or `0` when the breaker is closed / half-open.
 */
export function collectionPausedForMs(taskType: string, marketplace: string, now = Date.now()): number {
  const entry = breakers.get(breakerKey(taskType, marketplace));
  if (!entry) return 0;
  return Math.max(0, entry.pausedUntilMs - now);
}

/**
 * Record a block or throttle failure for `(taskType, marketplace)`.
 * Opens the circuit breaker once consecutive blocks reach `collectBreakerThreshold()`,
 * and returns the recommended retry cooldown delay in milliseconds.
 */
export function recordCollectionBlocked(
  taskType: string,
  marketplace: string,
  options: RecordCollectionBlockedOptions = {}
): number {
  const now = options.now ?? Date.now();
  const normalizedMarketplace = normalizeMarketplaceKey(marketplace);
  const key = `${taskType.trim()}::${normalizedMarketplace}`;
  const threshold = Math.max(1, Math.floor(options.threshold ?? collectBreakerThreshold()));
  const pauseMs = Math.max(0, Math.floor(options.pauseMs ?? collectBreakerPauseMs()));
  const cooldownMs = Math.max(0, Math.floor(options.cooldownMs ?? collectBlockCooldownMs()));
  const explicitRetryAfter =
    options.retryAfterMs !== undefined && Number.isFinite(options.retryAfterMs) && options.retryAfterMs > 0
      ? Math.min(MAX_RETRY_AFTER_MS, Math.round(options.retryAfterMs))
      : 0;

  const entry = breakers.get(key) ?? {
    taskType: taskType.trim(),
    marketplace: normalizedMarketplace,
    consecutiveBlocks: 0,
    pausedUntilMs: 0
  };
  entry.consecutiveBlocks += 1;

  if (entry.consecutiveBlocks >= threshold) {
    const openDuration = Math.max(pauseMs, explicitRetryAfter);
    if (openDuration > 0) {
      entry.pausedUntilMs = Math.max(entry.pausedUntilMs, now + openDuration);
    }
    breakers.set(key, entry);
    return Math.max(cooldownMs, openDuration);
  }

  breakers.set(key, entry);
  return Math.max(cooldownMs, explicitRetryAfter);
}

/** Clear consecutive block count and pause window after a clean collection success. */
export function recordCollectionSucceeded(taskType: string, marketplace: string): void {
  breakers.delete(breakerKey(taskType, marketplace));
}

/** Snapshot of all active or tripped `(taskType, marketplace)` breakers. */
export function getCollectionBreakerStates(now = Date.now()): CollectionBreakerState[] {
  const states: CollectionBreakerState[] = [];
  for (const entry of breakers.values()) {
    const pausedForMs = Math.max(0, entry.pausedUntilMs - now);
    if (entry.consecutiveBlocks <= 0 && pausedForMs <= 0) continue;
    states.push({
      taskType: entry.taskType,
      marketplace: entry.marketplace,
      consecutiveBlocks: entry.consecutiveBlocks,
      pausedUntil: pausedForMs > 0 ? new Date(entry.pausedUntilMs).toISOString() : null,
      pausedForMs
    });
  }
  return states.sort(
    (left, right) =>
      right.pausedForMs - left.pausedForMs ||
      right.consecutiveBlocks - left.consecutiveBlocks ||
      left.taskType.localeCompare(right.taskType) ||
      left.marketplace.localeCompare(right.marketplace)
  );
}

/** Test hook: clear all in-memory collection circuit breakers. */
export function resetCollectionBreakers(): void {
  breakers.clear();
}
