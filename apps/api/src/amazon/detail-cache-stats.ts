export interface DetailCacheStats {
  /** Detail reads served from the process-wide cache. */
  hits: number;
  /** Detail pages actually loaded because the value was missing. */
  misses: number;
}

let stats: DetailCacheStats = { hits: 0, misses: 0 };

export function recordDetailCacheHit(): void {
  stats.hits += 1;
}

export function recordDetailCacheMiss(): void {
  stats.misses += 1;
}

export function detailCacheStats(): DetailCacheStats {
  return { ...stats };
}

/** Test helper: reset the process-lifetime counters. */
export function resetDetailCacheStats(): void {
  stats = { hits: 0, misses: 0 };
}
