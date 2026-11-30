import type { DatabaseSync } from "node:sqlite";
import { inferIceType } from "@amazon-monitor/shared";
import { mapSnapshot, type SnapshotRow } from "./serp-mappers.js";
import { buildWhere, clampLimit, clampOffset, nowIso, whereEq, whereGte, whereLte, whereMarketplace, withTransaction } from "./sql-utils.js";
import type { Store } from "./types.js";

type KeywordSnapshotStoreMethods = Pick<
  Store,
  | "deleteSnapshotsForKeywordDate"
  | "insertSnapshots"
  | "listSnapshots"
  | "getPreviousSnapshots"
  | "getHistoryLowestPrices"
>;

export function createKeywordSnapshotStore(db: DatabaseSync): KeywordSnapshotStoreMethods {
  return {
    deleteSnapshotsForKeywordDate(keywordId, date) {
      withTransaction(db, () => {
        db.prepare("DELETE FROM amazon_keyword_serp_snapshot WHERE keyword_id = ? AND snapshot_date = ?").run(keywordId, date);
      });
    },

    insertSnapshots(items) {
      const statement = db.prepare(
        `INSERT INTO amazon_keyword_serp_snapshot
         (keyword_id, keyword, marketplace, snapshot_date, page_no, position_in_page, absolute_rank, organic_rank, sponsored_rank,
          asin, title, brand, image_url, product_url, current_price, original_price, coupon_text, coupon_value, coupon_rate,
          final_estimated_price, currency, rating, review_count, ice_type, is_sponsored, is_prime, deal_badge, delivery_text,
          bsr_rank, bsr_category, bsr_text, bestseller_ranks_json, detail_collected_at, data_source, last_synced_at, sync_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const storedAt = nowIso();
      withTransaction(db, () => {
        for (const item of items) {
          statement.run(
            item.keywordId, item.keyword, item.marketplace, item.snapshotDate, item.pageNo, item.positionInPage,
            item.absoluteRank, item.organicRank, item.sponsoredRank, item.asin, item.title, item.brand,
            item.imageUrl, item.productUrl, item.currentPrice, item.originalPrice ?? null, item.couponText,
            item.couponValue, item.couponRate, item.finalEstimatedPrice, item.currency, item.rating,
            item.reviewCount, item.iceType ?? inferIceType(item.title), item.isSponsored ? 1 : 0,
            item.isPrime ? 1 : 0, item.dealBadge, item.deliveryText, item.bsrRank, item.bsrCategory,
            item.bsrText, JSON.stringify(item.bestsellerRanks ?? []), item.detailCollectedAt ?? null,
            item.dataSource?.trim() || "manual", item.lastSyncedAt ?? storedAt, item.syncStatus ?? "manual"
          );
        }
      });
    },

    listSnapshots(filter = {}) {
      return listSnapshots(db, filter);
    },

    getPreviousSnapshots(keywordId, beforeDate) {
      const row = db.prepare(
        `SELECT snapshot_date FROM amazon_keyword_serp_snapshot
         WHERE keyword_id = ? AND snapshot_date < ?
         GROUP BY snapshot_date ORDER BY snapshot_date DESC LIMIT 1`
      ).get(keywordId, beforeDate) as { snapshot_date: string } | undefined;
      return row ? listSnapshots(db, { keywordId, date: row.snapshot_date }) : [];
    },

    getHistoryLowestPrices(asins, orgId) {
      if (!asins.length) return {};
      const requestedAsins = JSON.stringify([...new Set(asins)]);
      // The price index lets each lookup stop at the first eligible price.
      const rows = db.prepare(
        `SELECT requested.value AS asin, (
           SELECT s.current_price
           FROM amazon_keyword_serp_snapshot s
           WHERE s.asin = requested.value AND s.current_price IS NOT NULL
             AND (? IS NULL OR s.keyword_id IN (SELECT id FROM amazon_keyword_monitor WHERE org_id = ?))
           ORDER BY s.current_price
           LIMIT 1
         ) AS low_price
         FROM json_each(?) requested`
      ).all(orgId ?? null, orgId ?? null, requestedAsins) as Array<{ asin: string; low_price: number | null }>;
      return Object.fromEntries(rows.map((row) => [row.asin, row.low_price]));
    }
  };
}

function listSnapshots(
  db: DatabaseSync,
  filter: Parameters<Store["listSnapshots"]>[0] = {}
): ReturnType<Store["listSnapshots"]> {
  const { sql: where, params } = buildWhere(
    whereEq("s.snapshot_date", filter.date),
    whereEq("s.keyword_id", filter.keywordId),
    whereEq("s.keyword", filter.keyword),
    whereEq("s.asin", filter.asin),
    whereMarketplace("s.marketplace", filter.marketplace),
    whereGte("s.snapshot_date", filter.startDate),
    whereLte("s.snapshot_date", filter.endDate),
    whereEq("m.org_id", filter.orgId)
  );
  const limit = clampLimit(filter.limit);
  const offset = clampOffset(filter.offset);
  const pagination = limit > 0
    ? (offset > 0 ? `LIMIT ${limit} OFFSET ${offset}` : `LIMIT ${limit}`)
    : (offset > 0 ? `LIMIT -1 OFFSET ${offset}` : "");
  const rows = db.prepare(
    `SELECT s.* FROM amazon_keyword_serp_snapshot s
     INNER JOIN amazon_keyword_monitor m ON m.id = s.keyword_id
     ${where}
     ORDER BY s.snapshot_date DESC, s.keyword_id, s.absolute_rank
     ${pagination}`
  ).all(...params) as unknown as SnapshotRow[];
  return rows.map(mapSnapshot);
}

export function serpKeywordCountsByAsinMarket(
  db: DatabaseSync,
  items: Array<{ asin: string; marketplace: string }>,
  orgId?: number
): Map<string, number> {
  const uniquePairs = new Map<string, { asin: string; marketplace: string }>();
  for (const item of items) uniquePairs.set(`${item.marketplace}\0${item.asin}`, item);
  if (uniquePairs.size === 0) return new Map();

  const pairs = Array.from(uniquePairs.values());
  const valuesSql = pairs.map(() => "(?, ?)").join(", ");
  const params = pairs.flatMap((item) => [item.asin, item.marketplace]);
  // Seek to the next term of this monitor, or to the first term of the next monitor.
  // Separate range seeks skip repeated daily appearances of the same monitor and term.
  const rows = db.prepare(
    `WITH target(asin, marketplace) AS (VALUES ${valuesSql})
     SELECT t.asin, t.marketplace, (
       WITH RECURSIVE appearances(keyword_id, keyword) AS (
         SELECT s.keyword_id, s.keyword FROM amazon_keyword_serp_snapshot s
         WHERE s.id = (
           SELECT n.id FROM amazon_keyword_serp_snapshot n INDEXED BY idx_keyword_competitor_lookup
           WHERE n.asin = t.asin AND n.marketplace = t.marketplace
           ORDER BY n.keyword_id, n.keyword LIMIT 1
         )
         UNION ALL
         SELECT s.keyword_id, s.keyword FROM appearances a
         INNER JOIN amazon_keyword_serp_snapshot s ON s.id = COALESCE(
           (SELECT n.id FROM amazon_keyword_serp_snapshot n INDEXED BY idx_keyword_competitor_lookup
            WHERE n.asin = t.asin AND n.marketplace = t.marketplace
              AND n.keyword_id = a.keyword_id AND n.keyword > a.keyword
            ORDER BY n.keyword LIMIT 1),
           (SELECT n.id FROM amazon_keyword_serp_snapshot n INDEXED BY idx_keyword_competitor_lookup
            WHERE n.asin = t.asin AND n.marketplace = t.marketplace AND n.keyword_id > a.keyword_id
            ORDER BY n.keyword_id, n.keyword LIMIT 1)
         )
       )
       SELECT COUNT(DISTINCT keyword) FROM appearances
       WHERE (? IS NULL OR keyword_id IN (SELECT id FROM amazon_keyword_monitor WHERE org_id = ?))
     ) AS keyword_count
     FROM target t
     ORDER BY t.asin, t.marketplace`
  ).all(...params, orgId ?? null, orgId ?? null) as Array<{ asin: string; marketplace: string; keyword_count: number }>;
  return new Map(rows.map((row) => [`${row.marketplace}:${row.asin}`, Number(row.keyword_count)]));
}
