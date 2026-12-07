import type { StoreDatabase } from "./store-database.js";
import { inferIceType, type KeywordSerpSummary, type SerpSnapshot } from "@amazon-monitor/shared";
import { mapSnapshot, type SnapshotRow } from "./serp-mappers.js";
import { flagToInt } from "./json-utils.js";
import { buildWhere, clampLimit, clampOffset, insertRowsInBatches, nowIso, whereEq, whereGte, whereLte, whereMarketplace, withTransaction, jsonArraySql, type WhereBuilder } from "./sql-utils.js";
import type { Store } from "./types.js";

interface SerpSummaryRow {
  id: number;
  keyword_id: number;
  keyword: string;
  marketplace: string;
  snapshot_date: string;
  page_no: number;
  result_start: number | null;
  result_end: number | null;
  result_total: number | null;
  results_per_page: number | null;
  result_text: string | null;
  created_at: string;
}

type KeywordSnapshotStoreMethods = Pick<
  Store,
  | "deleteSnapshotsForKeywordDate"
  | "insertSnapshots"
  | "replaceKeywordSerpForDate"
  | "pruneSnapshotsBefore"
  | "listSnapshots"
  | "getPreviousSnapshots"
  | "getHistoryLowestPrices"
  | "replaceKeywordSerpSummaries"
  | "listKeywordSerpSummaries"
  | "listKeywordCompetition"
>;

export function createKeywordSnapshotStore(db: StoreDatabase): KeywordSnapshotStoreMethods {
  const deleteSnapshotSql = "DELETE FROM amazon_keyword_serp_snapshot WHERE keyword_id = ? AND snapshot_date = ?";

  return {
    deleteSnapshotsForKeywordDate(keywordId, date) {
      withTransaction(db, () => {
        db.prepare(deleteSnapshotSql).run(keywordId, date);
      });
    },

    pruneSnapshotsBefore(cutoffDate, orgId) {
      const params: unknown[] = [cutoffDate];
      let sql = "DELETE FROM amazon_keyword_serp_snapshot WHERE snapshot_date < ?";
      if (orgId !== undefined) {
        sql +=
          " AND keyword_id IN (SELECT id FROM amazon_keyword_monitor WHERE org_id = ?)";
        params.push(orgId);
      }
      const result = db.prepare(sql).run(...(params as never[]));
      return Number(result.changes ?? 0);
    },

    insertSnapshots(items) {
      withTransaction(db, () => insertSnapshotRows(db, items));
    },

    replaceKeywordSerpForDate(keywordId, date, items, summaries) {
      withTransaction(db, () => {
        db.prepare(deleteSnapshotSql).run(keywordId, date);
        insertSnapshotRows(db, items);
        replaceSerpSummaryRows(db, keywordId, date, summaries);
      });
    },

    listSnapshots(filter = {}) {
      return listSnapshots(db, filter);
    },

    getPreviousSnapshots(keywordId, beforeDate) {
      return listSnapshots(db, { keywordId }, {
        clause: `s.snapshot_date = (
          SELECT p.snapshot_date FROM amazon_keyword_serp_snapshot p
          WHERE p.keyword_id = ? AND p.snapshot_date < ?
          ORDER BY p.snapshot_date DESC LIMIT 1
        )`,
        params: [keywordId, beforeDate]
      });
    },

    replaceKeywordSerpSummaries(keywordId, date, items) {
      withTransaction(db, () => replaceSerpSummaryRows(db, keywordId, date, items));
    },

    listKeywordSerpSummaries(filter = {}) {
      const { sql: where, params } = buildWhere(
        whereEq("keyword_id", filter.keywordId),
        whereEq("snapshot_date", filter.date),
        whereGte("snapshot_date", filter.startDate),
        whereLte("snapshot_date", filter.endDate)
      );
      const limit = clampLimit(filter.limit);
      const offset = clampOffset(filter.offset);
      const pagination = limit > 0
        ? (offset > 0 ? `LIMIT ${limit} OFFSET ${offset}` : `LIMIT ${limit}`)
        : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
      const rows = db.prepare(
        `SELECT * FROM amazon_keyword_serp_summary ${where}
         ORDER BY snapshot_date DESC, page_no ${pagination}`
      ).all(...params) as unknown as SerpSummaryRow[];
      return rows.map((row) => ({
        id: row.id,
        keywordId: row.keyword_id,
        keyword: row.keyword,
        marketplace: row.marketplace,
        snapshotDate: row.snapshot_date,
        pageNo: row.page_no,
        resultStart: row.result_start,
        resultEnd: row.result_end,
        resultTotal: row.result_total,
        resultsPerPage: row.results_per_page,
        resultText: row.result_text,
        createdAt: row.created_at
      }));
    },

    listKeywordCompetition(keywordId, startDate, endDate) {
      const rows = db
        .prepare(
          `SELECT snapshot_date AS day,
                  COUNT(*) AS card_count,
                  SUM(CASE WHEN is_sponsored = 1 THEN 1 ELSE 0 END) AS sponsored_count,
                  SUM(CASE WHEN card_badge IS NOT NULL AND card_badge <> '' THEN 1 ELSE 0 END) AS badge_count,
                  SUM(CASE WHEN coupon_text IS NOT NULL AND coupon_text <> '' THEN 1 ELSE 0 END) AS coupon_count
           FROM amazon_keyword_serp_snapshot
           WHERE keyword_id = ? AND snapshot_date >= ? AND snapshot_date <= ?
           GROUP BY snapshot_date
           ORDER BY snapshot_date ASC`
        )
        .all(keywordId, startDate, endDate) as unknown as Array<{
          day: string;
          card_count: number;
          sponsored_count: number;
          badge_count: number;
          coupon_count: number;
        }>;
      return rows.map((row) => ({
        date: row.day,
        cardCount: Number(row.card_count ?? 0),
        sponsoredCount: Number(row.sponsored_count ?? 0),
        badgeCount: Number(row.badge_count ?? 0),
        couponCount: Number(row.coupon_count ?? 0)
      }));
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
             AND (CAST(? AS TEXT) IS NULL OR s.keyword_id IN (SELECT id FROM amazon_keyword_monitor WHERE org_id = ?))
           ORDER BY s.current_price
           LIMIT 1
         ) AS low_price
         FROM ${jsonArraySql(db, "?")} requested`
      ).all(orgId ?? null, orgId ?? null, requestedAsins) as Array<{ asin: string; low_price: number | null }>;
      return Object.fromEntries(rows.map((row) => [row.asin, row.low_price]));
    }
  };
}

function insertSnapshotRows(db: StoreDatabase, items: SerpSnapshot[]): void {
  const storedAt = nowIso();
  insertRowsInBatches(db,
    `INSERT INTO amazon_keyword_serp_snapshot
     (keyword_id, keyword, marketplace, snapshot_date, page_no, position_in_page, absolute_rank, organic_rank, sponsored_rank,
      asin, title, brand, image_url, product_url, current_price, original_price, coupon_text, coupon_value, coupon_rate,
      final_estimated_price, currency, rating, review_count, ice_type, is_sponsored, is_prime, deal_badge, delivery_text,
      bsr_rank, bsr_category, bsr_text, bestseller_ranks_json, detail_collected_at, card_badge, bought_in_past_month,
      seller_text, availability_text, rating_distribution_json,
      has_aplus_content, has_video, has_brand_story, date_first_available,
      data_source, last_synced_at, sync_status)`,
    items,
    (item) => [
      item.keywordId, item.keyword, item.marketplace, item.snapshotDate, item.pageNo, item.positionInPage,
      item.absoluteRank, item.organicRank, item.sponsoredRank, item.asin, item.title, item.brand,
      item.imageUrl, item.productUrl, item.currentPrice, item.originalPrice ?? null, item.couponText,
      item.couponValue, item.couponRate, item.finalEstimatedPrice, item.currency, item.rating,
      item.reviewCount, item.iceType ?? inferIceType(item.title), item.isSponsored ? 1 : 0,
      item.isPrime ? 1 : 0, item.dealBadge, item.deliveryText, item.bsrRank, item.bsrCategory,
      item.bsrText, JSON.stringify(item.bestsellerRanks ?? []), item.detailCollectedAt ?? null,
      item.cardBadge ?? null, item.boughtInPastMonth ?? null,
      item.sellerText ?? null, item.availabilityText ?? null,
      item.ratingDistribution ? JSON.stringify(item.ratingDistribution) : null,
      flagToInt(item.hasAplusContent), flagToInt(item.hasVideo), flagToInt(item.hasBrandStory),
      item.dateFirstAvailable ?? null,
      item.dataSource?.trim() || "manual", item.lastSyncedAt ?? storedAt, item.syncStatus ?? "manual"
    ]
  );
}

function replaceSerpSummaryRows(db: StoreDatabase, keywordId: number, date: string, items: KeywordSerpSummary[]): void {
  db.prepare("DELETE FROM amazon_keyword_serp_summary WHERE keyword_id = ? AND snapshot_date = ?").run(keywordId, date);
  insertRowsInBatches(db,
    `INSERT INTO amazon_keyword_serp_summary
     (keyword_id, keyword, marketplace, snapshot_date, page_no, result_start, result_end, result_total,
      results_per_page, result_text)`,
    items,
    (item) => [
      item.keywordId, item.keyword, item.marketplace, item.snapshotDate, item.pageNo,
      item.resultStart ?? null, item.resultEnd ?? null, item.resultTotal ?? null,
      item.resultsPerPage ?? null, item.resultText ?? null
    ],
    {
      sql: `ON CONFLICT(keyword_id, snapshot_date, page_no) DO UPDATE SET
        keyword = excluded.keyword,
        marketplace = excluded.marketplace,
        result_start = excluded.result_start,
        result_end = excluded.result_end,
        result_total = excluded.result_total,
        results_per_page = excluded.results_per_page,
        result_text = excluded.result_text`,
      key: (item) => JSON.stringify([item.keywordId, item.snapshotDate, item.pageNo])
    }
  );
}

function listSnapshots(
  db: StoreDatabase,
  filter: Parameters<Store["listSnapshots"]>[0] = {},
  dateCondition: WhereBuilder | null = whereEq("s.snapshot_date", filter.date)
): ReturnType<Store["listSnapshots"]> {
  const { sql: where, params } = buildWhere(
    dateCondition,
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
    : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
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
  db: StoreDatabase,
  items: Array<{ asin: string; marketplace: string }>,
  orgId?: number
): Map<string, number> {
  const uniquePairs = new Map<string, { asin: string; marketplace: string }>();
  for (const item of items) uniquePairs.set(`${item.marketplace}\0${item.asin}`, item);
  if (uniquePairs.size === 0) return new Map();

  const pairs = Array.from(uniquePairs.values());
  const valuesSql = pairs.map(() => "(?, ?)").join(", ");
  const params = pairs.flatMap((item) => [item.asin, item.marketplace]);
  // PostgreSQL can seek on the complete tuple and return both fields from its index.
  // SQLite needs separate range seeks to skip repeated dates within one monitor.
  const appearancesSql = db.dialect === "postgres"
    ? `(SELECT n.keyword_id, n.keyword FROM amazon_keyword_serp_snapshot n
        WHERE n.asin = t.asin AND n.marketplace = t.marketplace
        ORDER BY n.keyword_id, n.keyword LIMIT 1)
       UNION ALL
       SELECT following.keyword_id, following.keyword FROM appearances a
       CROSS JOIN LATERAL (
         SELECT n.keyword_id, n.keyword FROM amazon_keyword_serp_snapshot n
         WHERE n.asin = t.asin AND n.marketplace = t.marketplace
           AND (n.keyword_id, n.keyword) > (a.keyword_id, a.keyword)
         ORDER BY n.keyword_id, n.keyword LIMIT 1
       ) following`
    : `SELECT s.keyword_id, s.keyword FROM amazon_keyword_serp_snapshot s
         WHERE s.id = (
           SELECT n.id FROM amazon_keyword_serp_snapshot n
           WHERE n.asin = t.asin AND n.marketplace = t.marketplace
           ORDER BY n.keyword_id, n.keyword LIMIT 1
         )
         UNION ALL
         SELECT s.keyword_id, s.keyword FROM appearances a
         INNER JOIN amazon_keyword_serp_snapshot s ON s.id = COALESCE(
           (SELECT n.id FROM amazon_keyword_serp_snapshot n
            WHERE n.asin = t.asin AND n.marketplace = t.marketplace
              AND n.keyword_id = a.keyword_id AND n.keyword > a.keyword
            ORDER BY n.keyword LIMIT 1),
           (SELECT n.id FROM amazon_keyword_serp_snapshot n
            WHERE n.asin = t.asin AND n.marketplace = t.marketplace AND n.keyword_id > a.keyword_id
            ORDER BY n.keyword_id, n.keyword LIMIT 1)
         )`;
  const rows = db.prepare(
    `WITH target(asin, marketplace) AS (VALUES ${valuesSql})
     SELECT t.asin, t.marketplace, (
       WITH RECURSIVE appearances(keyword_id, keyword) AS (
         ${appearancesSql}
       )
       SELECT COUNT(DISTINCT keyword) FROM appearances
       WHERE (CAST(? AS TEXT) IS NULL OR keyword_id IN (SELECT id FROM amazon_keyword_monitor WHERE org_id = ?))
     ) AS keyword_count
     FROM target t
     ORDER BY t.asin, t.marketplace`
  ).all(...params, orgId ?? null, orgId ?? null) as Array<{ asin: string; marketplace: string; keyword_count: number }>;
  return new Map(rows.map((row) => [`${row.marketplace}:${row.asin}`, Number(row.keyword_count)]));
}
