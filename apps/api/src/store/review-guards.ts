import type { StoreDatabase } from "./store-database.js";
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
type ReviewPair = { categoryId: number; asin: string };

const MAX_BOUNDED_REVIEW_ROWS = 1000;

export function sanitizeBestsellerSnapshotRow(db: StoreDatabase, row: BestsellerSnapshotRow): BestsellerSnapshotRow {
  if (!isSuspiciousHistoricalReviewCount(db, row.category_id, row.asin, row.snapshot_date, row.review_count)) {
    return row;
  }
  return { ...row, review_count: null };
}

export function sanitizeBestsellerSnapshotRows(db: StoreDatabase, rows: BestsellerSnapshotRow[]): BestsellerSnapshotRow[] {
  return sanitizeSnapshotRows(db, rows);
}

export function sanitizeCategoryCollectionSnapshotRows(
  db: StoreDatabase,
  current: BestsellerSnapshotRow[],
  previous: BestsellerSnapshotRow[]
): BestsellerSnapshotRow[] {
  // Keep the single-date access paths when the legacy window must break date ties.
  const sanitizeSeparately = () => sanitizeSnapshotRows(db, current).concat(sanitizeSnapshotRows(db, previous));
  if (current.length + previous.length > MAX_BOUNDED_REVIEW_ROWS) return sanitizeSeparately();
  return sanitizeSnapshotRows(db, current.concat(previous), sanitizeSeparately);
}

function sanitizeSnapshotRows(
  db: StoreDatabase,
  rows: BestsellerSnapshotRow[],
  onDuplicateDates?: () => BestsellerSnapshotRow[]
): BestsellerSnapshotRow[] {
  const checkable = rows.filter((row) => row.review_count !== null);
  if (checkable.length === 0) {
    return rows;
  }

  const pairMap = new Map<string, ReviewPair & { firstDate: string; lastDate: string }>();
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

  let history: ReviewCountRow[];

  // Keep the nearest non-null date on either side so edge rows have the same neighbors.
  if (checkable.length <= MAX_BOUNDED_REVIEW_ROWS) {
    const placeholders = pairs.map(() => "(CAST(? AS bigint), ?, ?, ?)").join(", ");
    const params = pairs.flatMap((pair) => [pair.categoryId, pair.asin, pair.firstDate, pair.lastDate]);
    const indexHint = db.dialect === "postgres" ? "" : " INDEXED BY idx_bestseller_review_history";
    history = db.prepare(
      `WITH target(category_id, asin, first_date, last_date) AS (VALUES ${placeholders}),
       bounds AS MATERIALIZED (
         SELECT t.*,
           COALESCE((
             SELECT p.snapshot_date FROM amazon_bestseller_rank_snapshot p${indexHint}
             WHERE p.asin = t.asin AND p.category_id = t.category_id
               AND p.snapshot_date < t.first_date AND p.review_count IS NOT NULL
             ORDER BY p.snapshot_date DESC LIMIT 1
           ), t.first_date) AS lower_date,
           COALESCE((
             SELECT n.snapshot_date FROM amazon_bestseller_rank_snapshot n${indexHint}
             WHERE n.asin = t.asin AND n.category_id = t.category_id
               AND n.snapshot_date > t.last_date AND n.review_count IS NOT NULL
             ORDER BY n.snapshot_date ASC LIMIT 1
           ), t.last_date) AS upper_date
         FROM target t
       )
       SELECT s.category_id, s.asin, s.snapshot_date, s.review_count
       FROM bounds t CROSS JOIN amazon_bestseller_rank_snapshot s${indexHint}
       WHERE s.category_id = t.category_id AND s.asin = t.asin
         AND s.snapshot_date BETWEEN t.lower_date AND t.upper_date AND s.review_count IS NOT NULL
       ORDER BY s.category_id, s.asin, s.snapshot_date`
    ).all(...params) as ReviewCountRow[];
  } else {
    const { target, scope, params } = reviewHistorySource(pairs);
    history = db.prepare(
      `${target} SELECT s.category_id, s.asin, s.snapshot_date, s.review_count
       ${scope} ORDER BY s.category_id, s.asin, s.snapshot_date`
    ).all(...params) as ReviewCountRow[];
  }

  const { neighbors: neighborMap, duplicatePairs } = buildReviewNeighbors(history);
  if (duplicatePairs.size > 0) {
    if (onDuplicateDates) return onDuplicateDates();
    // Preserve the legacy window for date ties, scoped to the affected partitions.
    const affected = pairs.filter((pair) => duplicatePairs.has(`${pair.categoryId}|${pair.asin}`));
    const { target, scope, params } = reviewHistorySource(affected);
    const neighbors = db.prepare(
      `${target} SELECT s.category_id, s.asin, s.snapshot_date,
         LAG(s.review_count) OVER w AS prev_rc, LEAD(s.review_count) OVER w AS next_rc
       ${scope} WINDOW w AS (PARTITION BY s.category_id, s.asin ORDER BY s.snapshot_date)`
    ).all(...params) as ReviewNeighbors[];
    for (const n of neighbors) {
      neighborMap.set(`${n.category_id}|${n.asin}|${n.snapshot_date}`, n);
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

function reviewHistorySource(pairs: ReviewPair[]) {
  const placeholders = pairs.map(() => "(CAST(? AS bigint), ?)").join(", ");
  return {
    target: `WITH target(category_id, asin) AS (VALUES ${placeholders})`,
    scope: `FROM amazon_bestseller_rank_snapshot s
      JOIN target t ON s.category_id = t.category_id AND s.asin = t.asin
      WHERE s.review_count IS NOT NULL`,
    params: pairs.flatMap((pair) => [pair.categoryId, pair.asin])
  };
}

function buildReviewNeighbors(history: ReviewCountRow[]) {
  const neighbors = new Map<string, ReviewNeighborCounts>();
  const duplicatePairs = new Set<string>();
  for (let i = 0; i < history.length; i += 1) {
    const row = history[i];
    const before = history[i - 1];
    const after = history[i + 1];
    const previousOfSameProduct = before?.category_id === row.category_id && before.asin === row.asin;
    if (previousOfSameProduct && before.snapshot_date === row.snapshot_date) {
      duplicatePairs.add(`${row.category_id}|${row.asin}`);
    }
    neighbors.set(`${row.category_id}|${row.asin}|${row.snapshot_date}`, {
      prev_rc: previousOfSameProduct ? before.review_count : null,
      next_rc: after?.category_id === row.category_id && after.asin === row.asin ? after.review_count : null
    });
  }
  return { neighbors, duplicatePairs };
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
  db: StoreDatabase,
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
