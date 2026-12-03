import type { DatabaseSync } from "node:sqlite";
import { trustedPreviousReviewCount } from "@amazon-monitor/shared";
import type { CompetitorActivityEvent, ProductPriceHistory } from "@amazon-monitor/shared";
import type { BestsellerSnapshotRow } from "./snapshot-mappers.js";

type ReviewNeighbors = {
  category_id: number;
  asin: string;
  snapshot_date: string;
  prev_rc: number | null;
  next_rc: number | null;
};

type ReviewCountRow = Pick<ReviewNeighbors, "category_id" | "asin" | "snapshot_date"> & { review_count: number };
type ReviewNeighborCounts = Pick<ReviewNeighbors, "prev_rc" | "next_rc">;

const MAX_BOUNDED_REVIEW_ROWS = 1000;

export function sanitizeBestsellerSnapshotRow(db: DatabaseSync, row: BestsellerSnapshotRow): BestsellerSnapshotRow {
  if (!isSuspiciousHistoricalReviewCount(db, row.category_id, row.asin, row.snapshot_date, row.review_count)) {
    return row;
  }
  return { ...row, review_count: null };
}

export function sanitizeBestsellerSnapshotRows(db: DatabaseSync, rows: BestsellerSnapshotRow[]): BestsellerSnapshotRow[] {
  const checkable = rows.filter((row) => row.review_count !== null);
  if (checkable.length === 0) {
    return rows;
  }

  const pairMap = new Map<string, { categoryId: number; asin: string; firstDate: string; lastDate: string }>();
  for (const row of checkable) {
    const key = `${row.category_id}|${row.asin}`;
    const pair = pairMap.get(key);
    if (pair) {
      if (row.snapshot_date < pair.firstDate) pair.firstDate = row.snapshot_date;
      if (row.snapshot_date > pair.lastDate) pair.lastDate = row.snapshot_date;
    } else {
      pairMap.set(key, {
        categoryId: row.category_id,
        asin: row.asin,
        firstDate: row.snapshot_date,
        lastDate: row.snapshot_date
      });
    }
  }
  const pairs = Array.from(pairMap.values());

  const neighborColumns = `s.category_id, s.asin, s.snapshot_date,
    LAG(s.review_count) OVER w AS prev_rc, LEAD(s.review_count) OVER w AS next_rc`;
  const neighborWindow = "WINDOW w AS (PARTITION BY s.category_id, s.asin ORDER BY s.snapshot_date)";
  let neighborMap: Map<string, ReviewNeighborCounts> | null = null;

  // Keep the nearest non-null date on either side so edge rows have the same neighbors.
  const useBoundedHistory = checkable.length <= MAX_BOUNDED_REVIEW_ROWS;
  if (useBoundedHistory) {
    const placeholders = pairs.map(() => "(?, ?, ?, ?)").join(", ");
    const params = pairs.flatMap((pair) => [pair.categoryId, pair.asin, pair.firstDate, pair.lastDate]);
    const history = db.prepare(
      `WITH target(category_id, asin, first_date, last_date) AS (VALUES ${placeholders}),
       bounds AS MATERIALIZED (
         SELECT t.*,
           COALESCE((
             SELECT p.snapshot_date FROM amazon_bestseller_rank_snapshot p INDEXED BY idx_bestseller_asin_date
             WHERE p.asin = t.asin AND p.category_id = t.category_id
               AND p.snapshot_date < t.first_date AND p.review_count IS NOT NULL
             ORDER BY p.snapshot_date DESC LIMIT 1
           ), t.first_date) AS lower_date,
           COALESCE((
             SELECT n.snapshot_date FROM amazon_bestseller_rank_snapshot n INDEXED BY idx_bestseller_asin_date
             WHERE n.asin = t.asin AND n.category_id = t.category_id
               AND n.snapshot_date > t.last_date AND n.review_count IS NOT NULL
             ORDER BY n.snapshot_date ASC LIMIT 1
           ), t.last_date) AS upper_date
         FROM target t
       )
       SELECT s.category_id, s.asin, s.snapshot_date, s.review_count
       FROM bounds t CROSS JOIN amazon_bestseller_rank_snapshot s INDEXED BY idx_bestseller_asin_date
       WHERE s.category_id = t.category_id AND s.asin = t.asin
         AND s.snapshot_date BETWEEN t.lower_date AND t.upper_date AND s.review_count IS NOT NULL
       ORDER BY s.category_id, s.asin, s.snapshot_date`
    ).all(...params) as ReviewCountRow[];
    neighborMap = buildReviewNeighbors(history);
  }

  if (!neighborMap) {
    const placeholders = pairs.map(() => "(?, ?)").join(", ");
    const params = pairs.flatMap((pair) => [pair.categoryId, pair.asin]);
    const target = `WITH target(category_id, asin) AS (VALUES ${placeholders})`;
    const historyScope = `FROM amazon_bestseller_rank_snapshot s
      JOIN target t ON s.category_id = t.category_id AND s.asin = t.asin
      WHERE s.review_count IS NOT NULL`;

    if (!useBoundedHistory) {
      const history = db.prepare(
        `${target} SELECT s.category_id, s.asin, s.snapshot_date, s.review_count
         ${historyScope} ORDER BY s.category_id, s.asin, s.snapshot_date`
      ).all(...params) as ReviewCountRow[];
      neighborMap = buildReviewNeighbors(history);
    }

    if (!neighborMap) {
      // Legacy rows can share a date. Keep the original window plan for ordered ties.
      const neighbors = db.prepare(
        `${target} SELECT ${neighborColumns} ${historyScope} ${neighborWindow}`
      ).all(...params) as ReviewNeighbors[];
      neighborMap = new Map();
      for (const n of neighbors) {
        neighborMap.set(`${n.category_id}|${n.asin}|${n.snapshot_date}`, n);
      }
    }
  }

  return rows.map((row) => {
    if (row.review_count === null) {
      return row;
    }
    const entry = neighborMap.get(`${row.category_id}|${row.asin}|${row.snapshot_date}`);
    if (!entry) {
      return row;
    }
    const prevSuspicious = entry.prev_rc !== null && trustedPreviousReviewCount(row.review_count, entry.prev_rc) === null;
    const nextSuspicious = entry.next_rc !== null && trustedPreviousReviewCount(row.review_count, entry.next_rc) === null;
    if (prevSuspicious || nextSuspicious) {
      return { ...row, review_count: null };
    }
    return row;
  });
}

function buildReviewNeighbors(history: ReviewCountRow[]): Map<string, ReviewNeighborCounts> | null {
  const neighbors = new Map<string, ReviewNeighborCounts>();
  for (let i = 0; i < history.length; i += 1) {
    const row = history[i];
    const before = history[i - 1];
    const after = history[i + 1];
    const previousOfSameProduct = before?.category_id === row.category_id && before.asin === row.asin;
    if (previousOfSameProduct && before.snapshot_date === row.snapshot_date) return null;
    neighbors.set(`${row.category_id}|${row.asin}|${row.snapshot_date}`, {
      prev_rc: previousOfSameProduct ? before.review_count : null,
      next_rc: after?.category_id === row.category_id && after.asin === row.asin ? after.review_count : null
    });
  }
  return neighbors;
}

export function sanitizeProductPriceHistory(item: ProductPriceHistory): ProductPriceHistory {
  const reviewCount = item.reviewCount ?? null;
  const previousReviewCount = trustedPreviousReviewCount(reviewCount, item.previousReviewCount ?? null);
  const reviewCountChange = previousReviewCount !== null && reviewCount !== null ? reviewCount - previousReviewCount : null;
  return {
    ...item,
    reviewCount,
    previousReviewCount,
    reviewCountChange
  };
}

export function shouldExposeActivityEvent(event: CompetitorActivityEvent): boolean {
  if (event.eventType !== "review_growth") {
    return true;
  }
  const change = event.reviewCountChange ?? parseReviewGrowthChange(event.eventSummary);
  if (change === null || change < 10) {
    return false;
  }
  const previousReviewCount =
    event.reviewCountBefore ?? parseReviewGrowthBeforeAfter(event.eventSummary)?.before ?? null;
  const reviewCountAfter = event.reviewCountAfter ?? parseReviewGrowthBeforeAfter(event.eventSummary)?.after ?? null;
  return trustedPreviousReviewCount(reviewCountAfter, previousReviewCount) !== null;
}

function isSuspiciousHistoricalReviewCount(
  db: DatabaseSync,
  categoryId: number,
  asin: string,
  snapshotDate: string,
  reviewCount: number | null
): boolean {
  if (reviewCount === null) {
    return false;
  }
  const neighbors = db
    .prepare(
      `SELECT review_count FROM (
        SELECT review_count
        FROM amazon_bestseller_rank_snapshot
        WHERE category_id = ? AND asin = ? AND snapshot_date < ? AND review_count IS NOT NULL
        ORDER BY snapshot_date DESC
        LIMIT 1
      )
      UNION ALL
      SELECT review_count FROM (
        SELECT review_count
        FROM amazon_bestseller_rank_snapshot
        WHERE category_id = ? AND asin = ? AND snapshot_date > ? AND review_count IS NOT NULL
        ORDER BY snapshot_date ASC
        LIMIT 1
      )`
    )
    .all(categoryId, asin, snapshotDate, categoryId, asin, snapshotDate) as Array<{ review_count: number }>;
  return neighbors.some((neighbor) => trustedPreviousReviewCount(reviewCount, neighbor.review_count) === null);
}

function parseReviewGrowthChange(summary: string | null): number | null {
  const match = summary?.match(/\bup\s+([\d,]+)\b/i);
  if (!match) {
    return null;
  }
  const value = Number(match[1].replace(/,/g, ""));
  return Number.isFinite(value) ? value : null;
}

function parseReviewGrowthBeforeAfter(summary: string | null): { before: number; after: number } | null {
  const match = summary?.match(/\bfrom\s+([\d,]+)\s+to\s+([\d,]+)\b/i);
  if (!match) {
    return null;
  }
  const before = Number(match[1].replace(/,/g, ""));
  const after = Number(match[2].replace(/,/g, ""));
  return Number.isFinite(before) && Number.isFinite(after) ? { before, after } : null;
}
