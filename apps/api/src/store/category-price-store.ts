import type { StoreDatabase } from "./store-database.js";
import { trustedPreviousReviewCount } from "@amazon-monitor/shared";
import type { BestsellerRankSnapshot } from "@amazon-monitor/shared";
import { mapProductPriceHistory, type ProductPriceHistoryRow } from "./snapshot-mappers.js";
import { sanitizeProductPriceHistory } from "./review-guards.js";
import { isoDateOffset } from "./date-utils.js";
import { buildWhere, clampLimit, clampOffset, insertRowsInBatches, whereEq, whereGte, whereLte, withTransaction } from "./sql-utils.js";
import type { Store } from "./types.js";

type CategoryPriceStoreMethods = Pick<Store,
  "replaceProductPriceHistoryForDate" | "getCategoryReviewPrices" | "listProductPriceHistory"
>;

type PriceLowRow = {
  t30_low: number | null;
  t60_low: number | null;
  t90_low: number | null;
  monitoring_low: number | null;
};

export function createCategoryPriceStore(
  db: StoreDatabase,
  snapshots: Pick<Store, "getPreviousCategorySnapshots">
): CategoryPriceStoreMethods {
  return {
    replaceProductPriceHistoryForDate(categoryId, date, items, previousSnapshots) {
      withTransaction(db, () => {
        db.prepare("DELETE FROM amazon_product_price_history WHERE category_id = ? AND snapshot_date = ?").run(categoryId, date);
        if (items.length === 0) return;

        const baseline = previousSnapshots ?? snapshots.getPreviousCategorySnapshots(categoryId, date);
        const previousByAsin = new Map(baseline.map((item) => [item.asin, item]));

        const priceLows = readCategoryPriceLows(db, categoryId, date, items);
        insertRowsInBatches(db,
          `INSERT INTO amazon_product_price_history
           (snapshot_date, category_id, category_name, marketplace, asin, brand, title, current_price,
            review_count, previous_review_count, review_count_change, ice_type, coupon_text, coupon_value, coupon_rate, deal_badge,
            final_estimated_price, t30_low_price, t60_low_price, t90_low_price, monitoring_low_price)`,
          items,
          (item) => {
            const previous = previousByAsin.get(item.asin) ?? null;
            const previousReviewCount = trustedPreviousReviewCount(item.reviewCount, previous?.reviewCount ?? null);
            const reviewCountChange = previousReviewCount !== null && item.reviewCount !== null ? item.reviewCount - previousReviewCount : null;
            const lows = priceLows.get(priceKey(item))!;
            return [
              item.snapshotDate, item.categoryId, item.categoryName, item.marketplace, item.asin, item.brand,
              item.title, item.currentPrice, item.reviewCount, previousReviewCount, reviewCountChange,
              item.iceType ?? null, item.couponText, item.couponValue, item.couponRate, item.dealBadge,
              item.finalEstimatedPrice, lows.t30_low, lows.t60_low, lows.t90_low, lows.monitoring_low
            ];
          },
          {
            sql: `ON CONFLICT(snapshot_date, category_id, asin, marketplace) DO UPDATE SET
              category_name = excluded.category_name,
              brand = excluded.brand,
              title = excluded.title,
              current_price = excluded.current_price,
              review_count = excluded.review_count,
              previous_review_count = excluded.previous_review_count,
              review_count_change = excluded.review_count_change,
              ice_type = excluded.ice_type,
              coupon_text = excluded.coupon_text,
              coupon_value = excluded.coupon_value,
              coupon_rate = excluded.coupon_rate,
              deal_badge = excluded.deal_badge,
              final_estimated_price = excluded.final_estimated_price,
              t30_low_price = excluded.t30_low_price,
              t60_low_price = excluded.t60_low_price,
              t90_low_price = excluded.t90_low_price,
              monitoring_low_price = excluded.monitoring_low_price`,
            key: (item) => JSON.stringify([item.snapshotDate, item.categoryId, item.asin, item.marketplace])
          }
        );
      });
    },

    getCategoryReviewPrices(categoryId, date, orgId) {
      const rows = db.prepare(`
        SELECT p.asin, p.current_price
        FROM amazon_product_price_history p
        INNER JOIN amazon_bestseller_category_monitor cm ON cm.id = p.category_id
        WHERE p.category_id = ? AND p.snapshot_date = ? AND cm.org_id = ?
        ORDER BY p.current_price IS NULL, COALESCE(p.t30_low_price, p.current_price), p.id
      `).all(categoryId, date, orgId) as Array<{ asin: string; current_price: number | null }>;
      // Legacy history can have multiple marketplaces for one ASIN on the same day.
      const prices = new Map<string, number | null>();
      for (const row of rows) {
        if (!prices.has(row.asin)) prices.set(row.asin, row.current_price);
      }
      return prices;
    },

    listProductPriceHistory(filter = {}) {
      const { sql: where, params } = buildWhere(
        whereEq("cm.org_id", filter.orgId),
        whereEq("p.snapshot_date", filter.date),
        whereEq("p.category_id", filter.categoryId),
        whereEq("p.asin", filter.asin),
        whereEq("p.marketplace", filter.marketplace),
        whereEq("p.brand", filter.brand),
        whereGte("p.snapshot_date", filter.startDate),
        whereLte("p.snapshot_date", filter.endDate)
      );
      // Default to 500 when no limit is requested — the three-way JOIN plus
      // computed-column ORDER BY is expensive, and unbounded returns on this
      // large table cause dashboard slowdowns.
      const clamped = clampLimit(filter.limit) || 500;
      const offset = clampOffset(filter.offset);
      const pagination = offset > 0 ? `LIMIT ${clamped} OFFSET ${offset}` : `LIMIT ${clamped}`;
      return (
        db
          .prepare(
            `SELECT p.*,
              COALESCE(s.image_url, m.image_url) AS image_url,
              COALESCE(s.product_url, m.product_url) AS product_url
             FROM amazon_product_price_history p
             INNER JOIN amazon_bestseller_category_monitor cm ON cm.id = p.category_id
             LEFT JOIN amazon_bestseller_rank_snapshot s
              ON s.snapshot_date = p.snapshot_date
              AND s.category_id = p.category_id
              AND s.asin = p.asin
              AND s.marketplace = p.marketplace
             LEFT JOIN amazon_product_master m
              ON m.asin = p.asin AND m.marketplace = p.marketplace
             ${where}
             ORDER BY p.snapshot_date DESC, p.category_id, p.current_price IS NULL, COALESCE(p.t30_low_price, p.current_price) ASC, p.asin
             ${pagination}`
          )
          .all(...params) as unknown as ProductPriceHistoryRow[]
      ).map((row) => sanitizeProductPriceHistory(mapProductPriceHistory(row)));
    },

  };
}

function priceKey(item: { asin: string; marketplace: string }): string {
  return JSON.stringify([item.asin, item.marketplace]);
}

function readCategoryPriceLows(
  db: StoreDatabase,
  categoryId: number,
  date: string,
  items: BestsellerRankSnapshot[]
): Map<string, PriceLowRow> {
  const t30Start = isoDateOffset(date, -29);
  const t60Start = isoDateOffset(date, -59);
  const t90Start = isoDateOffset(date, -89);
  const hasOlderSnapshots = db.prepare(`
    SELECT 1 FROM amazon_bestseller_rank_snapshot WHERE category_id = ? AND snapshot_date < ? LIMIT 1
  `).get(categoryId, t90Start);
  const priceScope = `s.category_id = i.category_id AND s.marketplace = t.marketplace
    AND s.asin = t.asin AND s.current_price IS NOT NULL`;
  // Seek by price first. During a backfill, a few future prices can precede the
  // first historical match. After eight candidates, reuse the recent low and
  // scan only the older date range for a lower price.
  const monitoringLow = hasOlderSnapshots ? `COALESCE(
    (SELECT CASE WHEN s.snapshot_date <= i.as_of THEN s.current_price END
     FROM amazon_bestseller_rank_snapshot s WHERE ${priceScope}
     ORDER BY s.current_price, s.snapshot_date LIMIT 1),
    (SELECT MIN(candidate.current_price) FROM (
       SELECT s.current_price, s.snapshot_date
       FROM amazon_bestseller_rank_snapshot s WHERE ${priceScope}
       ORDER BY s.current_price, s.snapshot_date LIMIT 7 OFFSET 1
     ) candidate WHERE candidate.snapshot_date <= i.as_of),
    (SELECT MIN(CASE WHEN s.snapshot_date < i.t90_start THEN s.current_price END)
     FROM amazon_bestseller_rank_snapshot s WHERE ${priceScope} AND s.snapshot_date < i.t90_start
       AND (recent.t90_low IS NULL OR s.current_price < recent.t90_low)),
    recent.t90_low
  )` : "recent.t90_low";
  const targets = Array.from(new Map(items.map((item) => [priceKey(item), [item.marketplace, item.asin]])).values());
  const prices = new Map<string, PriceLowRow>();
  const input = `input(category_id, as_of, t30_start, t60_start, t90_start) AS (VALUES (CAST(? AS bigint), ?, ?, ?, ?))`;
  const selectRecent = `SELECT MIN(CASE WHEN s.snapshot_date >= i.t30_start THEN s.current_price END) AS t30_low,
    MIN(CASE WHEN s.snapshot_date >= i.t60_start THEN s.current_price END) AS t60_low,
    MIN(s.current_price) AS t90_low`;
  const recentScope = `${priceScope} AND s.snapshot_date BETWEEN i.t90_start AND i.as_of`;
  const inputParams = [categoryId, date, t30Start, t60Start, t90Start];

  if (db.dialect !== "postgres") {
    // Individual covering-index reads are faster than a grouped join on SQLite.
    const read = db.prepare(`
      WITH target(marketplace, asin) AS (VALUES (?, ?)), ${input},
      recent AS (
        ${selectRecent} FROM input i CROSS JOIN target t CROSS JOIN amazon_bestseller_rank_snapshot s
        WHERE ${recentScope}
      )
      SELECT recent.*, ${monitoringLow} AS monitoring_low
      FROM ${hasOlderSnapshots ? "input i CROSS JOIN target t CROSS JOIN recent" : "recent"}
    `);
    for (const [marketplace, asin] of targets) {
      const row = read.get(marketplace, asin, ...inputParams) as PriceLowRow;
      prices.set(priceKey({ marketplace, asin }), row);
    }
    return prices;
  }

  for (let start = 0; start < targets.length; start += 100) {
    const batch = targets.slice(start, start + 100);
    const placeholders = batch.map(() => "(?, ?)").join(", ");
    const rows = db.prepare(`
      WITH target(marketplace, asin) AS (VALUES ${placeholders}), ${input}
      SELECT t.marketplace, t.asin, recent.*, ${monitoringLow} AS monitoring_low
      FROM input i CROSS JOIN target t
      CROSS JOIN LATERAL (
        ${selectRecent} FROM amazon_bestseller_rank_snapshot s WHERE ${recentScope}
      ) recent
    `).all(...batch.flat(), ...inputParams) as Array<PriceLowRow & { marketplace: string; asin: string }>;
    for (const row of rows) prices.set(priceKey(row), row);
  }
  return prices;
}

