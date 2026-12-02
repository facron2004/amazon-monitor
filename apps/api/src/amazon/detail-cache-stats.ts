export type DetailCacheSource = "keyword" | "category";

export interface DetailCacheSourceStats {
  hits: number;
  misses: number;
}

export interface DetailCacheStats {
  /** Detail reads served from the process-wide cache (all sources). */
  hits: number;
  /** Detail pages actually loaded because the value was missing (all sources). */
  misses: number;
  bySource: Record<DetailCacheSource, DetailCacheSourceStats>;
}

let stats: DetailCacheStats = emptyStats();

function emptyStats(): DetailCacheStats {
  return {
    hits: 0,
    misses: 0,
    bySource: {
      keyword: { hits: 0, misses: 0 },
      category: { hits: 0, misses: 0 }
    }
  };
}

export function recordDetailCacheHit(source: DetailCacheSource = "keyword"): void {
  stats.hits += 1;
  stats.bySource[source].hits += 1;
}

export function recordDetailCacheMiss(source: DetailCacheSource = "keyword"): void {
  stats.misses += 1;
  stats.bySource[source].misses += 1;
}

export function detailCacheStats(): DetailCacheStats {
  return {
    hits: stats.hits,
    misses: stats.misses,
    bySource: {
      keyword: { ...stats.bySource.keyword },
      category: { ...stats.bySource.category }
    }
  };
}

/** Test helper: reset the process-lifetime counters. */
export function resetDetailCacheStats(): void {
  stats = emptyStats();
}
