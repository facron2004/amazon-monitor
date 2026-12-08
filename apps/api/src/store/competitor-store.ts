import type { StoreDatabase, StoreValue } from "./store-database.js";
import {
  buildCompetitorDailyKpiSnapshot,
  diffCompetitorDailyKpis,
  inferIceType,
  isAllowedAmazonMarketplace,
  isAmazonOwnedHost,
  isoDateOffset,
} from "@amazon-monitor/shared";
import type {
  CompetitorDailyKpiSnapshot,
  CompetitorPoolItem,
  SerpSnapshot,
} from "@amazon-monitor/shared";
import {
  keywordCompetitorReasons,
  keywordCompetitorTier,
} from "./competitor-domain.js";
import {
  mapCompetitor,
  mapCompetitorFolder,
  normalizeCompetitorTier,
  type CompetitorFolderRow,
  type CompetitorRow,
} from "./competitor-mappers.js";
import { flagToInt } from "./json-utils.js";
import { serpKeywordCountsByAsinMarket } from "./keyword-snapshot-store.js";
import { buildWhere, insertRowsInBatches, nowIso, withTransaction, jsonArraySql } from "./sql-utils.js";
import type { Store } from "./types.js";

type CompetitorStoreMethods = Pick<
  Store,
  | "upsertCompetitorsFromSnapshots"
  | "createManualCompetitor"
  | "createManualCompetitors"
  | "listCompetitorReviewCandidates"
  | "listCompetitors"
  | "getCompetitor"
  | "listCompetitorFolders"
  | "captureCompetitorDailyKpiSnapshot"
  | "getCompetitorKpiComparison"
  | "getProductLink"
>;

const competitorOrderSql = `cp.is_key_competitor DESC,
  CASE cp.competitor_tier WHEN 'core' THEN 1 WHEN 'rising' THEN 2 WHEN 'activity' THEN 3 ELSE 4 END,
  COALESCE(cp.latest_category_rank, cp.latest_bsr_rank, cp.latest_rank, 999999), cp.asin`;

function hasCompetitorSortTie(previous: CompetitorRow | undefined, current: CompetitorRow): boolean {
  if (previous?.asin !== current.asin || previous.is_key_competitor !== current.is_key_competitor) return false;
  return normalizeCompetitorTier(previous.competitor_tier) === normalizeCompetitorTier(current.competitor_tier) &&
    (previous.latest_category_rank ?? previous.latest_bsr_rank ?? previous.latest_rank ?? 999999) ===
    (current.latest_category_rank ?? current.latest_bsr_rank ?? current.latest_rank ?? 999999);
}

export function createCompetitorStore(
  db: StoreDatabase,
): CompetitorStoreMethods {
  const manualStatement = db.prepare(
    `INSERT INTO amazon_competitor_pool
     (org_id, asin, marketplace, title, brand, image_url, first_seen_keyword, first_seen_date, last_seen_date,
      appear_keyword_count, best_rank, latest_rank, latest_product_url, source_type, first_seen_source,
      competitor_tier, competitor_reasons_json, is_key_competitor, status, updated_at)
     VALUES (?, ?, ?, ?, ?, '', '手动添加', ?, ?, 0, NULL, NULL, ?, 'manual', 'manual', 'watch', '["手动添加"]', 0, 1, ?)
     ON CONFLICT(org_id, asin, marketplace) DO UPDATE SET
       title = excluded.title,
       brand = COALESCE(excluded.brand, amazon_competitor_pool.brand),
       latest_product_url = COALESCE(amazon_competitor_pool.latest_product_url, excluded.latest_product_url),
       competitor_reasons_json = CASE
         WHEN amazon_competitor_pool.source_type = 'manual' THEN excluded.competitor_reasons_json
         ELSE amazon_competitor_pool.competitor_reasons_json
       END,
       status = 1,
       updated_at = excluded.updated_at`,
  );

  function upsertManual(
    input: Parameters<Store["createManualCompetitor"]>[0],
    orgId: number,
  ): CompetitorPoolItem {
    // 手动竞品的 latest_product_url 是用 marketplace 拼出来的；不校验就等于允许
    // 把任意 host 写进竞品池（前端「打开 Amazon」会直接用它）。接受 Amazon-owned
    // host，也接受市场代码（US/DE…）以兼容既有数据，其它一律拒绝。
    if (!isAmazonOwnedHost(input.marketplace) && !isAllowedAmazonMarketplace(input.marketplace)) {
      throw Object.assign(new Error("Competitor marketplace must be an Amazon domain"), { statusCode: 400 });
    }
    const now = nowIso();
    manualStatement.run(
      orgId,
      input.asin,
      input.marketplace,
      input.title,
      input.brand ?? null,
      now.slice(0, 10),
      now.slice(0, 10),
      `https://${input.marketplace}/dp/${input.asin}`,
      now,
    );
    const row = db
      .prepare(
        "SELECT * FROM amazon_competitor_pool WHERE org_id = ? AND asin = ? AND marketplace = ?",
      )
      .get(orgId, input.asin, input.marketplace) as unknown as CompetitorRow;
    return mapCompetitor(row);
  }

  function listCompetitors(
    filter: Parameters<Store["listCompetitors"]>[0] = {},
  ): CompetitorPoolItem[] {
    if (filter.asins?.length === 0) return [];
    const joins: string[] = [];
    const clauses = ["cp.status = 1"];
    const joinParams: StoreValue[] = [];
    const whereParams: StoreValue[] = [];
    if (filter.orgId !== undefined) {
      clauses.push("cp.org_id = ?");
      whereParams.push(filter.orgId);
    }
    if (filter.keywordId) {
      joins.push(`INNER JOIN (
        SELECT DISTINCT s.asin, s.marketplace FROM amazon_keyword_serp_snapshot s
        INNER JOIN amazon_keyword_monitor m ON m.id = s.keyword_id
        WHERE s.keyword_id = ? AND (CAST(? AS TEXT) IS NULL OR m.org_id = ?)
      ) k1 ON k1.asin = cp.asin AND k1.marketplace = cp.marketplace`);
      joinParams.push(
        filter.keywordId,
        filter.orgId ?? null,
        filter.orgId ?? null,
      );
    }
    if (filter.keyword) {
      joins.push(`INNER JOIN (
        SELECT DISTINCT s.asin, s.marketplace FROM amazon_keyword_serp_snapshot s
        INNER JOIN amazon_keyword_monitor m ON m.id = s.keyword_id
        WHERE s.keyword = ? AND (CAST(? AS TEXT) IS NULL OR m.org_id = ?)
      ) k2 ON k2.asin = cp.asin AND k2.marketplace = cp.marketplace`);
      joinParams.push(
        filter.keyword,
        filter.orgId ?? null,
        filter.orgId ?? null,
      );
    }
    if (filter.sourceType) {
      clauses.push("cp.source_type = ?");
      whereParams.push(filter.sourceType);
    }
    if (filter.tier) {
      clauses.push("cp.competitor_tier = ?");
      whereParams.push(filter.tier);
    }
    if (filter.priceMin !== undefined) {
      clauses.push("cp.latest_price IS NOT NULL AND cp.latest_price >= ?");
      whereParams.push(filter.priceMin);
    }
    if (filter.priceMax !== undefined) {
      clauses.push("cp.latest_price IS NOT NULL AND cp.latest_price <= ?");
      whereParams.push(filter.priceMax);
    }
    function selectRows(asins?: readonly string[]): CompetitorRow[] {
      const { sql: where, params } = buildWhere(
        { clause: clauses.join(" AND "), params: whereParams },
        asins && { clause: `cp.asin IN (SELECT value FROM ${jsonArraySql(db, "?")})`, param: JSON.stringify(asins) },
      );
      return db.prepare(
        `SELECT cp.* FROM amazon_competitor_pool cp
       ${joins.join(" ")}
       ${where}
       ORDER BY ${competitorOrderSql}`,
      ).all(...joinParams, ...params) as unknown as CompetitorRow[];
    }

    const rows = selectRows(filter.asins);
    if (filter.asins && rows.some((row, index) => hasCompetitorSortTie(rows[index - 1], row))) {
      // A different query plan can reorder tied marketplace rows for the same ASIN.
      const asins = new Set(filter.asins);
      return selectRows().filter((row) => asins.has(row.asin)).map(mapCompetitor);
    }
    return rows.map(mapCompetitor);
  }

  function readDailyKpiSnapshot(
    orgId: number,
    date: string,
  ): CompetitorDailyKpiSnapshot | null {
    const row = db
      .prepare(
        `SELECT snapshot_date, total_count, core_count, new_count, price_active_count, key_count
       FROM amazon_competitor_daily_kpi_snapshot
       WHERE org_id = ? AND snapshot_date = ?`,
      )
      .get(orgId, date) as
      | {
          snapshot_date: string;
          total_count: number;
          core_count: number;
          new_count: number;
          price_active_count: number;
          key_count: number;
        }
      | undefined;
    return row
      ? {
          date: row.snapshot_date,
          total: row.total_count,
          core: row.core_count,
          new: row.new_count,
          priceActive: row.price_active_count,
          key: row.key_count,
        }
      : null;
  }

  return {
    upsertCompetitorsFromSnapshots(items, orgId = 1) {
      const unique = new Map<string, SerpSnapshot>();
      for (const item of items)
        unique.set(`${item.marketplace}:${item.asin}`, item);
      const rows = Array.from(unique.values());
      const keywordCounts = serpKeywordCountsByAsinMarket(db, rows, orgId);
      withTransaction(db, () => insertRowsInBatches(
        db,
        keywordCompetitorInsertSql,
        rows,
        (item) => [
          orgId,
          item.asin,
          item.marketplace,
          item.title,
          item.brand,
          item.imageUrl,
          item.keyword,
          item.snapshotDate,
          item.snapshotDate,
          keywordCounts.get(`${item.marketplace}:${item.asin}`) ?? 0,
          item.absoluteRank,
          item.absoluteRank,
          item.currentPrice,
          item.currentPrice,
          item.reviewCount,
          item.productUrl,
          item.couponText,
          item.dealBadge,
          item.bsrRank,
          item.bsrCategory,
          item.bsrText,
          JSON.stringify(item.bestsellerRanks ?? []),
          item.cardBadge ?? null,
          item.boughtInPastMonth ?? null,
          item.sellerText ?? null,
          item.availabilityText ?? null,
          item.ratingDistribution ? JSON.stringify(item.ratingDistribution) : null,
          flagToInt(item.hasAplusContent),
          flagToInt(item.hasVideo),
          flagToInt(item.hasBrandStory),
          item.dateFirstAvailable ?? null,
          "keyword",
          `keyword:${item.keyword}`,
          null,
          null,
          item.iceType ?? inferIceType(item.title),
          keywordCompetitorTier(item),
          JSON.stringify(keywordCompetitorReasons(item)),
          0,
          1,
          nowIso(),
        ],
        {
          sql: keywordCompetitorConflictSql,
          key: (item) => `${item.marketplace}:${item.asin}`,
        },
      ));
    },

    createManualCompetitor(input, orgId = 1) {
      return upsertManual(input, orgId);
    },

    createManualCompetitors(inputs, orgId = 1) {
      const items: CompetitorPoolItem[] = [];
      withTransaction(db, () => {
        for (const input of inputs) items.push(upsertManual(input, orgId));
      });
      return items;
    },

    listCompetitors,

    listCompetitorReviewCandidates(orgId) {
      const rows = db.prepare(`SELECT cp.id, cp.asin, cp.marketplace, cp.competitor_tier, cp.latest_rank
        FROM amazon_competitor_pool cp WHERE cp.org_id = ? AND cp.status = 1
        ORDER BY ${competitorOrderSql}`).all(orgId) as Array<Pick<CompetitorRow,
          "id" | "asin" | "marketplace" | "competitor_tier" | "latest_rank">>;
      return rows.map(({ id, asin, marketplace, competitor_tier, latest_rank }) => ({
        id, asin, marketplace, competitorTier: normalizeCompetitorTier(competitor_tier), latestRank: latest_rank
      }));
    },

    captureCompetitorDailyKpiSnapshot(orgId, date) {
      // Ensure semantics: the HTTP read path (`GET /api/competitors/kpis`)
      // calls this on every poll, but the snapshot is a "first visit of the
      // day" freeze. Rebuilding it re-reads and re-maps the whole competitor
      // pool (thousands of rows) just to overwrite identical counts, so an
      // existing row is returned as-is and nothing is written.
      const captured = readDailyKpiSnapshot(orgId, date);
      if (captured) return captured;

      const watchStates = db
        .prepare(
          "SELECT asin, watch_level FROM asin_watch_states WHERE org_id = ?",
        )
        .all(orgId) as Array<{
        asin: string;
        watch_level: "NORMAL" | "POTENTIAL" | "CORE";
      }>;
      const snapshot = buildCompetitorDailyKpiSnapshot(
        date,
        listCompetitors({ orgId }),
        watchStates.map((state) => ({
          asin: state.asin,
          watchLevel: state.watch_level,
        })),
      );
      // Two first requests of the day can race; `DO NOTHING` makes the loser a
      // no-op instead of overwriting the winner, and re-reading below hands
      // every caller the same persisted row.
      db.prepare(
        `INSERT INTO amazon_competitor_daily_kpi_snapshot
         (org_id, snapshot_date, total_count, core_count, new_count, price_active_count, key_count, captured_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(org_id, snapshot_date) DO NOTHING`,
      ).run(
        orgId,
        date,
        snapshot.total,
        snapshot.core,
        snapshot.new,
        snapshot.priceActive,
        snapshot.key,
        nowIso(),
      );
      return readDailyKpiSnapshot(orgId, date) ?? snapshot;
    },

    getCompetitorKpiComparison(orgId, date) {
      const current = readDailyKpiSnapshot(orgId, date);
      if (!current) {
        throw new Error(`Competitor KPI snapshot ${date} is not captured`);
      }
      const previous = readDailyKpiSnapshot(orgId, isoDateOffset(date, -1));
      return {
        current,
        previous,
        delta: diffCompetitorDailyKpis(current, previous),
      };
    },

    getCompetitor(id, orgId) {
      const row = db
        .prepare(
          "SELECT * FROM amazon_competitor_pool WHERE id = ? AND status = 1 AND (CAST(? AS TEXT) IS NULL OR org_id = ?)",
        )
        .get(id, orgId ?? null, orgId ?? null) as unknown as
        CompetitorRow | undefined;
      return row ? mapCompetitor(row) : null;
    },

    listCompetitorFolders(orgId) {
      const rows = db
        .prepare(
          `SELECT k.id AS keyword_id, k.keyword, k.marketplace,
          COUNT(DISTINCT s.asin) AS competitor_count, MAX(s.snapshot_date) AS latest_snapshot_date
         FROM amazon_keyword_monitor k
         LEFT JOIN amazon_keyword_serp_snapshot s ON s.keyword_id = k.id
         WHERE (CAST(? AS TEXT) IS NULL OR k.org_id = ?)
         GROUP BY k.id, k.keyword, k.marketplace
         ORDER BY k.id`,
        )
        .all(orgId ?? null, orgId ?? null) as unknown as CompetitorFolderRow[];
      return rows.map(mapCompetitorFolder);
    },

    getProductLink(asin, keywordId, orgId) {
      const params: StoreValue[] = [asin, orgId ?? null, orgId ?? null];
      const keywordClause = keywordId ? "AND s.keyword_id = ?" : "";
      if (keywordId) params.push(keywordId);
      const snapshot = db
        .prepare(
          `SELECT s.asin, s.marketplace, s.product_url FROM amazon_keyword_serp_snapshot s
         INNER JOIN amazon_keyword_monitor m ON m.id = s.keyword_id
         WHERE s.asin = ? AND (CAST(? AS TEXT) IS NULL OR m.org_id = ?) ${keywordClause}
         ORDER BY s.snapshot_date DESC, s.absolute_rank ASC LIMIT 1`,
        )
        .get(...params) as
        | { asin: string; marketplace: string; product_url: string | null }
        | undefined;
      if (snapshot?.product_url) {
        return {
          asin: snapshot.asin,
          marketplace: snapshot.marketplace,
          url: snapshot.product_url,
        };
      }
      const competitor = db
        .prepare(
          "SELECT asin, marketplace, latest_product_url FROM amazon_competitor_pool WHERE asin = ? AND (CAST(? AS TEXT) IS NULL OR org_id = ?) LIMIT 1",
        )
        .get(asin, orgId ?? null, orgId ?? null) as
        | {
            asin: string;
            marketplace: string;
            latest_product_url: string | null;
          }
        | undefined;
      return competitor?.latest_product_url
        ? {
            asin: competitor.asin,
            marketplace: competitor.marketplace,
            url: competitor.latest_product_url,
          }
        : null;
    },
  };
}

const keywordCompetitorInsertSql = `INSERT INTO amazon_competitor_pool
     (org_id, asin, marketplace, title, brand, image_url, first_seen_keyword, first_seen_date, last_seen_date,
      appear_keyword_count, best_rank, latest_rank, lowest_price, latest_price, latest_review_count, latest_product_url,
      coupon_text, deal_badge, latest_bsr_rank, latest_bsr_category, latest_bsr_text, latest_bestseller_ranks_json,
      card_badge, bought_in_past_month,
      seller_text, availability_text, rating_distribution_json,
      has_aplus_content, has_video, has_brand_story, date_first_available,
      source_type, first_seen_source, latest_category_name, latest_category_rank, ice_type, competitor_tier,
      competitor_reasons_json, is_key_competitor, status, updated_at)`;
const keywordCompetitorConflictSql = `ON CONFLICT(org_id, asin, marketplace) DO UPDATE SET
      title = excluded.title, brand = COALESCE(excluded.brand, amazon_competitor_pool.brand),
      image_url = excluded.image_url, last_seen_date = excluded.last_seen_date,
      appear_keyword_count = excluded.appear_keyword_count,
      -- 最佳排名是「历次观测里的最小值」：任一侧为空时保留非空的那一侧，
      -- 否则一次 NULL 观测（手动添加 / 迁移遗留行、解析不到排名）会把已有的
      -- 历史最佳抹成 NULL。类目采集的那份 upsert 就是这个语义。
      best_rank = CASE
        WHEN amazon_competitor_pool.best_rank IS NULL THEN excluded.best_rank
        WHEN excluded.best_rank IS NULL THEN amazon_competitor_pool.best_rank
        WHEN amazon_competitor_pool.best_rank < excluded.best_rank THEN amazon_competitor_pool.best_rank
        ELSE excluded.best_rank END,
      latest_rank = excluded.latest_rank,
      lowest_price = CASE WHEN amazon_competitor_pool.lowest_price IS NULL THEN excluded.lowest_price
        WHEN excluded.lowest_price IS NULL THEN amazon_competitor_pool.lowest_price
        ELSE CASE WHEN amazon_competitor_pool.lowest_price < excluded.lowest_price THEN amazon_competitor_pool.lowest_price ELSE excluded.lowest_price END END,
      latest_price = excluded.latest_price, latest_review_count = excluded.latest_review_count,
      latest_product_url = excluded.latest_product_url, coupon_text = excluded.coupon_text,
      deal_badge = excluded.deal_badge, latest_bsr_rank = excluded.latest_bsr_rank,
      latest_bsr_category = excluded.latest_bsr_category, latest_bsr_text = excluded.latest_bsr_text,
      latest_bestseller_ranks_json = excluded.latest_bestseller_ranks_json,
      card_badge = COALESCE(excluded.card_badge, amazon_competitor_pool.card_badge),
      bought_in_past_month = COALESCE(excluded.bought_in_past_month, amazon_competitor_pool.bought_in_past_month),
      seller_text = COALESCE(excluded.seller_text, amazon_competitor_pool.seller_text),
      availability_text = COALESCE(excluded.availability_text, amazon_competitor_pool.availability_text),
      rating_distribution_json = COALESCE(excluded.rating_distribution_json, amazon_competitor_pool.rating_distribution_json),
      has_aplus_content = COALESCE(excluded.has_aplus_content, amazon_competitor_pool.has_aplus_content),
      has_video = COALESCE(excluded.has_video, amazon_competitor_pool.has_video),
      has_brand_story = COALESCE(excluded.has_brand_story, amazon_competitor_pool.has_brand_story),
      date_first_available = COALESCE(excluded.date_first_available, amazon_competitor_pool.date_first_available),
      source_type = CASE WHEN amazon_competitor_pool.source_type IN ('category', 'hybrid') THEN 'hybrid' ELSE 'keyword' END,
      first_seen_source = COALESCE(amazon_competitor_pool.first_seen_source, excluded.first_seen_source),
      ice_type = excluded.ice_type,
      competitor_tier = CASE WHEN amazon_competitor_pool.competitor_tier = 'core' THEN 'core' ELSE excluded.competitor_tier END,
      competitor_reasons_json = excluded.competitor_reasons_json, updated_at = excluded.updated_at`;
