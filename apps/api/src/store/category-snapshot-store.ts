import type { StoreDatabase } from "./store-database.js";
import { inferIceType } from "@amazon-monitor/shared";
import type { BestsellerRankSnapshot, CompetitorActivityEvent } from "@amazon-monitor/shared";
import { categoryCompetitorReasons, categoryCompetitorTier } from "./competitor-domain.js";
import { isoDateOffset } from "./date-utils.js";
import { serpKeywordCountsByAsinMarket } from "./keyword-snapshot-store.js";
import { mapBestsellerSnapshot, type BestsellerSnapshotRow } from "./snapshot-mappers.js";
import { sanitizeBestsellerSnapshotRows, sanitizeCategoryCollectionSnapshotRows } from "./review-guards.js";
import { flagToInt } from "./json-utils.js";
import { buildWhere, clampLimit, clampOffset, insertRowsInBatches, nowIso, whereEq, whereGte, whereLte, whereMarketplace, withTransaction } from "./sql-utils.js";
import type { Store } from "./types.js";

type CategorySnapshotStoreMethods = Pick<
  Store,
  | "deleteCategorySnapshotsForDate"
  | "insertCategorySnapshots"
  | "pruneCategorySnapshotsBefore"
  | "listCategorySnapshots"
  | "getPreviousCategorySnapshots"
  | "getCategoryCollectionSnapshots"
  | "getCategoryThreeDayRisingAsins"
  | "upsertProductMasterFromCategorySnapshots"
  | "upsertCompetitorsFromCategorySnapshots"
>;

const previousCategorySnapshotDateSql = `(
  SELECT p.snapshot_date FROM amazon_bestseller_rank_snapshot p
  WHERE p.category_id = ? AND p.snapshot_date < ?
  ORDER BY p.snapshot_date DESC LIMIT 1
)`;

export function createCategorySnapshotStore(db: StoreDatabase): CategorySnapshotStoreMethods {
  return {
    deleteCategorySnapshotsForDate(categoryId, date) {
      withTransaction(db, () => {
        db.prepare("DELETE FROM amazon_bestseller_rank_snapshot WHERE category_id = ? AND snapshot_date = ?").run(categoryId, date);
        // The derived-data replacement methods clear their own rows. Quality upserts
        // still need this cleanup so a former category name cannot leave stale quality.
        db.prepare("DELETE FROM amazon_bsr_snapshot_quality WHERE source_type = 'category_bestseller' AND source_id = ? AND snapshot_date = ?").run(
          categoryId,
          date
        );
        db.prepare("DELETE FROM amazon_category_daily_report WHERE category_id = ? AND report_date = ?").run(categoryId, date);
      });
    },

    pruneCategorySnapshotsBefore(cutoffDate, orgId) {
      const params: unknown[] = [cutoffDate];
      let sql = "DELETE FROM amazon_bestseller_rank_snapshot WHERE snapshot_date < ?";
      if (orgId !== undefined) {
        sql += " AND category_id IN (SELECT id FROM amazon_category_monitor WHERE org_id = ?)";
        params.push(orgId);
      }
      const result = db.prepare(sql).run(...(params as never[]));
      return Number(result.changes ?? 0);
    },

    insertCategorySnapshots(items) {
      const storedAt = nowIso();
      withTransaction(db, () => insertRowsInBatches(db,
        `INSERT INTO amazon_bestseller_rank_snapshot
        (category_id, category_name, marketplace, snapshot_date, rank_no, asin, title, brand, image_url, product_url,
         current_price, original_price, coupon_text, coupon_value, coupon_rate, final_estimated_price, currency,
         rating, review_count, ice_type, is_prime, deal_badge, bsr_rank, bsr_category, card_badge, bought_in_past_month,
         detail_collected_at, seller_text, availability_text, rating_distribution_json,
         has_aplus_content, has_video, has_brand_story, date_first_available,
         data_source, last_synced_at, sync_status)`,
        items,
        (item) => [
          item.categoryId, item.categoryName, item.marketplace, item.snapshotDate, item.rank,
          item.asin, item.title, item.brand, item.imageUrl, item.productUrl, item.currentPrice,
          item.originalPrice ?? null, item.couponText, item.couponValue, item.couponRate,
          item.finalEstimatedPrice, item.currency, item.rating, item.reviewCount,
          item.iceType ?? inferIceType(item.title), item.isPrime ? 1 : 0, item.dealBadge,
          item.bsrRank, item.bsrCategory, item.cardBadge ?? null, item.boughtInPastMonth ?? null,
          item.detailCollectedAt ?? null, item.sellerText ?? null, item.availabilityText ?? null,
          item.ratingDistribution ? JSON.stringify(item.ratingDistribution) : null,
          flagToInt(item.hasAplusContent), flagToInt(item.hasVideo), flagToInt(item.hasBrandStory),
          item.dateFirstAvailable ?? null,
          item.dataSource?.trim() || "manual", item.lastSyncedAt ?? storedAt, item.syncStatus ?? "manual"
        ]
      ));
    },

    listCategorySnapshots(filter = {}) {
      const { sql: where, params } = buildWhere(
        whereEq("m.org_id", filter.orgId),
        whereEq("s.snapshot_date", filter.date),
        whereEq("s.category_id", filter.categoryId),
        whereEq("s.asin", filter.asin),
        whereMarketplace("s.marketplace", filter.marketplace),
        whereEq("s.brand", filter.brand),
        whereGte("s.snapshot_date", filter.startDate),
        whereLte("s.snapshot_date", filter.endDate)
      );
      const clamped = clampLimit(filter.limit);
      const offset = clampOffset(filter.offset);
      const pagination = clamped > 0
        ? (offset > 0 ? `LIMIT ${clamped} OFFSET ${offset}` : `LIMIT ${clamped}`)
        : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
      const rows = db.prepare(`SELECT s.* FROM amazon_bestseller_rank_snapshot s
        INNER JOIN amazon_bestseller_category_monitor m ON m.id = s.category_id
        ${where} ORDER BY s.snapshot_date DESC, s.category_id, s.rank_no ${pagination}`).all(
        ...params
      ) as unknown as BestsellerSnapshotRow[];
      return sanitizeBestsellerSnapshotRows(db, rows).map((row) => mapBestsellerSnapshot(row));
    },

    getPreviousCategorySnapshots(categoryId, beforeDate, orgId) {
      const { sql: where, params } = buildWhere(
        whereEq("s.category_id", categoryId),
        whereEq("m.org_id", orgId),
        {
          clause: `s.snapshot_date = ${previousCategorySnapshotDateSql}`,
          params: [categoryId, beforeDate]
        }
      );
      const rows = db.prepare(`SELECT s.* FROM amazon_bestseller_rank_snapshot s
        INNER JOIN amazon_bestseller_category_monitor m ON m.id = s.category_id
        ${where} ORDER BY s.snapshot_date DESC, s.category_id, s.rank_no`).all(...params) as unknown as BestsellerSnapshotRow[];
      return sanitizeBestsellerSnapshotRows(db, rows).map(mapBestsellerSnapshot);
    },

    getCategoryCollectionSnapshots(categoryId, date, orgId) {
      const limit = 1000;
      const rows = db.prepare(`WITH current_snapshots AS (
          SELECT s.* FROM amazon_bestseller_rank_snapshot s
          INNER JOIN amazon_bestseller_category_monitor m ON m.id = s.category_id
          WHERE s.category_id = ? AND m.org_id = ? AND s.snapshot_date = ?
          ORDER BY s.rank_no LIMIT ?
        )
        SELECT * FROM current_snapshots
        UNION ALL
        SELECT s.* FROM amazon_bestseller_rank_snapshot s
        INNER JOIN amazon_bestseller_category_monitor m ON m.id = s.category_id
        WHERE s.category_id = ? AND m.org_id = ? AND s.snapshot_date = ${previousCategorySnapshotDateSql}
        ORDER BY snapshot_date DESC, category_id, rank_no
      `).all(categoryId, orgId, date, limit + 1, categoryId, orgId, categoryId, date) as unknown as BestsellerSnapshotRow[];
      const hasTiedRanks = rows.some((row, index) => {
        const prior = rows[index - 1];
        return prior?.snapshot_date === row.snapshot_date && prior.rank_no === row.rank_no;
      });
      if (hasTiedRanks) {
        // A combined SQL sort can change the order of ties, including at the current-day limit.
        return {
          snapshots: this.listCategorySnapshots({ categoryId, date, orgId, limit }),
          previousSnapshots: this.getPreviousCategorySnapshots(categoryId, date, orgId)
        };
      }
      const current = rows.filter((row) => row.snapshot_date === date);
      const previous = rows.slice(current.length);
      const boundedCurrent = current.slice(0, limit);
      const sanitized = sanitizeCategoryCollectionSnapshotRows(db, boundedCurrent, previous).map(mapBestsellerSnapshot);
      return { snapshots: sanitized.slice(0, boundedCurrent.length), previousSnapshots: sanitized.slice(boundedCurrent.length) };
    },

    getCategoryThreeDayRisingAsins(categoryId, date, orgId) {
      const dates = [isoDateOffset(date, -2), isoDateOffset(date, -1), date];
      // Seek the three dates even when the planner would prefer grouping the full ASIN history.
      // The prior ascending rank scan kept the highest rank number on duplicate dates.
      const rows = db.prepare(
        `WITH ranks AS (
           SELECT s.asin,
             MAX(CASE WHEN s.snapshot_date = ? THEN s.rank_no END) AS first_rank,
             MAX(CASE WHEN s.snapshot_date = ? THEN s.rank_no END) AS second_rank,
             MAX(CASE WHEN s.snapshot_date = ? THEN s.rank_no END) AS third_rank
           FROM amazon_bestseller_rank_snapshot s
           INNER JOIN amazon_bestseller_category_monitor m ON m.id = s.category_id
           WHERE s.category_id = ? AND m.org_id = ? AND s.snapshot_date IN (?, ?, ?)
           GROUP BY s.asin
         )
         SELECT asin FROM ranks
         WHERE first_rank > second_rank AND second_rank > third_rank`
      ).all(...dates, categoryId, orgId, ...dates) as Array<{ asin: string }>;
      return new Set(rows.map((row) => row.asin));
    },

    upsertProductMasterFromCategorySnapshots(items) {
      const unique = new Map<string, BestsellerRankSnapshot>();
      for (const item of items) {
        unique.set(`${item.marketplace}:${item.asin}`, item);
      }
      withTransaction(db, () => insertRowsInBatches(db,
        `INSERT INTO amazon_product_master
         (asin, marketplace, title, brand, image_url, product_url, first_seen_date, first_seen_category,
          last_seen_date, latest_category_name, latest_rank, latest_price, rating, review_count, updated_at)`,
        Array.from(unique.values()),
        (item) => [
          item.asin,
          item.marketplace,
          item.title,
          item.brand,
          item.imageUrl,
          item.productUrl,
          item.snapshotDate,
          item.categoryName,
          item.snapshotDate,
          item.categoryName,
          item.rank,
          item.currentPrice,
          item.rating,
          item.reviewCount,
          nowIso()
        ],
        {
          sql: `ON CONFLICT(asin, marketplace) DO UPDATE SET
          title = excluded.title,
          brand = COALESCE(excluded.brand, amazon_product_master.brand),
          image_url = excluded.image_url,
          product_url = excluded.product_url,
          last_seen_date = excluded.last_seen_date,
          latest_category_name = excluded.latest_category_name,
          latest_rank = excluded.latest_rank,
          latest_price = excluded.latest_price,
          rating = excluded.rating,
          review_count = excluded.review_count,
          updated_at = excluded.updated_at`,
          key: (item) => `${item.marketplace}:${item.asin}`
        }
      ));
    },

    upsertCompetitorsFromCategorySnapshots(items, activityEvents = [], orgId = 1) {
      const unique = new Map<string, BestsellerRankSnapshot>();
      for (const item of items) {
        unique.set(`${item.marketplace}:${item.asin}`, item);
      }
      const eventsByAsin = new Map<string, CompetitorActivityEvent[]>();
      for (const event of activityEvents) {
        if (!event.asin) {
          continue;
        }
        const key = `${event.marketplace}:${event.asin}`;
        const events = eventsByAsin.get(key);
        if (events) {
          events.push(event);
        } else {
          eventsByAsin.set(key, [event]);
        }
      }
      const rows = Array.from(unique.values());
      const keywordCounts = serpKeywordCountsByAsinMarket(db, rows, orgId);
      const insertSql = `INSERT INTO amazon_competitor_pool
         (org_id, asin, marketplace, title, brand, image_url, first_seen_keyword, first_seen_date, last_seen_date,
          appear_keyword_count, best_rank, latest_rank, lowest_price, latest_price, latest_review_count, latest_product_url,
          coupon_text, deal_badge,
          latest_bsr_rank, latest_bsr_category, latest_bsr_text, latest_bestseller_ranks_json,
          card_badge, bought_in_past_month,
          seller_text, availability_text, rating_distribution_json,
          has_aplus_content, has_video, has_brand_story, date_first_available,
          source_type, first_seen_source, latest_category_name, latest_category_rank, ice_type, competitor_tier, competitor_reasons_json,
          is_key_competitor, status, updated_at)`;
      const conflictSql = `ON CONFLICT(org_id, asin, marketplace) DO UPDATE SET
          title = excluded.title,
          brand = COALESCE(excluded.brand, amazon_competitor_pool.brand),
          image_url = excluded.image_url,
          last_seen_date = excluded.last_seen_date,
          appear_keyword_count = excluded.appear_keyword_count,
          best_rank = CASE
            WHEN amazon_competitor_pool.best_rank IS NULL THEN excluded.best_rank
            WHEN excluded.best_rank IS NULL THEN amazon_competitor_pool.best_rank
            ELSE CASE WHEN amazon_competitor_pool.best_rank < excluded.best_rank THEN amazon_competitor_pool.best_rank ELSE excluded.best_rank END
          END,
          latest_rank = CASE
            WHEN amazon_competitor_pool.source_type IN ('category', 'hybrid') THEN excluded.latest_rank
            ELSE amazon_competitor_pool.latest_rank
          END,
          lowest_price = CASE
            WHEN amazon_competitor_pool.lowest_price IS NULL THEN excluded.lowest_price
            WHEN excluded.lowest_price IS NULL THEN amazon_competitor_pool.lowest_price
            ELSE CASE WHEN amazon_competitor_pool.lowest_price < excluded.lowest_price THEN amazon_competitor_pool.lowest_price ELSE excluded.lowest_price END
          END,
          latest_price = excluded.latest_price,
          latest_review_count = excluded.latest_review_count,
          latest_product_url = excluded.latest_product_url,
          coupon_text = excluded.coupon_text,
          deal_badge = excluded.deal_badge,
          latest_bsr_rank = excluded.latest_bsr_rank,
          latest_bsr_category = excluded.latest_bsr_category,
          card_badge = COALESCE(excluded.card_badge, amazon_competitor_pool.card_badge),
          bought_in_past_month = COALESCE(excluded.bought_in_past_month, amazon_competitor_pool.bought_in_past_month),
          seller_text = COALESCE(excluded.seller_text, amazon_competitor_pool.seller_text),
          availability_text = COALESCE(excluded.availability_text, amazon_competitor_pool.availability_text),
          rating_distribution_json = COALESCE(excluded.rating_distribution_json, amazon_competitor_pool.rating_distribution_json),
          has_aplus_content = COALESCE(excluded.has_aplus_content, amazon_competitor_pool.has_aplus_content),
          has_video = COALESCE(excluded.has_video, amazon_competitor_pool.has_video),
          has_brand_story = COALESCE(excluded.has_brand_story, amazon_competitor_pool.has_brand_story),
          date_first_available = COALESCE(excluded.date_first_available, amazon_competitor_pool.date_first_available),
          source_type = CASE
            WHEN amazon_competitor_pool.source_type = 'keyword' THEN 'hybrid'
            WHEN amazon_competitor_pool.source_type = 'hybrid' THEN 'hybrid'
            ELSE 'category'
          END,
          first_seen_source = COALESCE(amazon_competitor_pool.first_seen_source, excluded.first_seen_source),
          latest_category_name = excluded.latest_category_name,
          latest_category_rank = excluded.latest_category_rank,
          ice_type = excluded.ice_type,
          competitor_tier = CASE
            WHEN amazon_competitor_pool.competitor_tier = 'core' OR excluded.competitor_tier = 'core' THEN 'core'
            WHEN amazon_competitor_pool.competitor_tier = 'rising' OR excluded.competitor_tier = 'rising' THEN 'rising'
            WHEN amazon_competitor_pool.competitor_tier = 'activity' OR excluded.competitor_tier = 'activity' THEN 'activity'
            ELSE 'watch'
          END,
          competitor_reasons_json = excluded.competitor_reasons_json,
          updated_at = excluded.updated_at`;
      withTransaction(db, () => insertRowsInBatches(
        db,
        insertSql,
        rows,
        (item) => {
          const events = eventsByAsin.get(`${item.marketplace}:${item.asin}`) ?? [];
          const tier = categoryCompetitorTier(item, events);
          return [
            orgId,
            item.asin,
            item.marketplace,
            item.title,
            item.brand,
            item.imageUrl,
            `[Category] ${item.categoryName}`,
            item.snapshotDate,
            item.snapshotDate,
            keywordCounts.get(`${item.marketplace}:${item.asin}`) ?? 0,
            item.rank,
            item.rank,
            item.currentPrice,
            item.currentPrice,
            item.reviewCount,
            item.productUrl,
            item.couponText,
            item.dealBadge,
            item.bsrRank,
            item.bsrCategory,
            null,
            JSON.stringify([{ rank: item.bsrRank ?? item.rank, category: item.bsrCategory ?? item.categoryName, url: null }]),
            item.cardBadge ?? null,
            item.boughtInPastMonth ?? null,
            item.sellerText ?? null,
            item.availabilityText ?? null,
            item.ratingDistribution ? JSON.stringify(item.ratingDistribution) : null,
            flagToInt(item.hasAplusContent),
            flagToInt(item.hasVideo),
            flagToInt(item.hasBrandStory),
            item.dateFirstAvailable ?? null,
            "category",
            `category:${item.categoryName}`,
            item.categoryName,
            item.rank,
            item.iceType ?? inferIceType(item.title),
            tier,
            JSON.stringify(categoryCompetitorReasons(item, events)),
            0,
            1,
            nowIso()
          ];
        },
        { sql: conflictSql, key: (item) => `${item.marketplace}:${item.asin}` }
      ));
    },

  };
}

