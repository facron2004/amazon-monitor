import type { StoreDatabase } from "./store-database.js";
import { offsetStoreDate } from "./sql-utils.js";

export interface CategorySnapshotContext {
  competitorPoolStatus: "active" | "ignored" | "missing";
  previousRank: number | null;
  sevenDayReferenceRank: number | null;
  sevenDayRankChange: number | null;
  firstListedDate: string;
  daysListed: number;
  isNewListing: boolean;
}

interface CategorySnapshotContextRow {
  asin: string;
  marketplace: string;
  current_rank: number;
  competitor_pool_status: CategorySnapshotContext["competitorPoolStatus"];
  previous_rank: number | null;
  seven_day_reference_rank: number | null;
  first_listed_date: string;
  days_listed: number;
  is_new_listing: number;
}

export function loadCategorySnapshotContexts(
  db: StoreDatabase,
  categoryId: number,
  date: string,
  orgId?: number
): Map<string, CategorySnapshotContext> {
  // The previous shape materialised the whole category history three times over
  // (listing_stats GROUP BY, previous_rank_rows and seven_day_rank_rows window
  // functions) and joined the ~100 current products only afterwards, so a
  // 100-product detail read scanned 12k+ snapshot rows per CTE. Driving from
  // current_products and probing `idx_bestseller_category_asin_date` per ASIN
  // keeps every subquery to a single index seek and returns identical values:
  // * `previous_rank` is still "highest id on date-1";
  // * `seven_day_reference_rank` is still "the latest snapshot at or before
  //   date-7", so a product without data inside the 7-day window keeps falling
  //   back to an older rank (no [date-7, date] lower bound!);
  // * `first_listed_date`/`days_listed` still span the full history up to date.
  const rows = db.prepare(
    `WITH current_products AS (
       SELECT asin, marketplace, category_id, rank_no AS current_rank
       FROM amazon_bestseller_rank_snapshot
       WHERE category_id = ? AND snapshot_date = ?
     ),
     product_stats AS (
       SELECT c.asin, c.marketplace, c.category_id, c.current_rank,
        (SELECT MIN(s.snapshot_date) FROM amazon_bestseller_rank_snapshot s
          WHERE s.category_id = c.category_id AND s.asin = c.asin AND s.marketplace = c.marketplace
            AND s.snapshot_date <= ?) AS first_listed_date,
        (SELECT COUNT(DISTINCT s.snapshot_date) FROM amazon_bestseller_rank_snapshot s
          WHERE s.category_id = c.category_id AND s.asin = c.asin AND s.marketplace = c.marketplace
            AND s.snapshot_date <= ?) AS days_listed
       FROM current_products c
     )
     SELECT p.asin, p.marketplace, p.current_rank,
      CASE WHEN cp.id IS NULL THEN 'missing' WHEN cp.status = 1 THEN 'active' ELSE 'ignored' END AS competitor_pool_status,
      (SELECT s.rank_no FROM amazon_bestseller_rank_snapshot s
        WHERE s.category_id = p.category_id AND s.asin = p.asin AND s.marketplace = p.marketplace
          AND s.snapshot_date = ?
        ORDER BY s.id DESC LIMIT 1) AS previous_rank,
      (SELECT s.rank_no FROM amazon_bestseller_rank_snapshot s
        WHERE s.category_id = p.category_id AND s.asin = p.asin AND s.marketplace = p.marketplace
          AND s.snapshot_date <= ?
        ORDER BY s.snapshot_date DESC, s.id DESC LIMIT 1) AS seven_day_reference_rank,
      p.first_listed_date,
      p.days_listed,
      CASE WHEN p.first_listed_date >= ? THEN 1 ELSE 0 END AS is_new_listing
     FROM product_stats p
     LEFT JOIN amazon_competitor_pool cp
      ON cp.asin = p.asin AND cp.marketplace = p.marketplace AND (CAST(? AS TEXT) IS NULL OR cp.org_id = ?)`
  ).all(
    categoryId,
    date,
    date,
    date,
    offsetStoreDate(date, -1),
    offsetStoreDate(date, -7),
    offsetStoreDate(date, -29),
    orgId ?? null,
    orgId ?? null
  ) as unknown as CategorySnapshotContextRow[];

  return new Map(rows.map((row) => [
    `${row.marketplace}:${row.asin}`,
    {
      competitorPoolStatus: row.competitor_pool_status,
      previousRank: row.previous_rank,
      sevenDayReferenceRank: row.seven_day_reference_rank,
      sevenDayRankChange: row.seven_day_reference_rank === null
        ? null
        : row.seven_day_reference_rank - row.current_rank,
      firstListedDate: row.first_listed_date,
      daysListed: row.days_listed,
      isNewListing: Boolean(row.is_new_listing)
    }
  ]));
}
