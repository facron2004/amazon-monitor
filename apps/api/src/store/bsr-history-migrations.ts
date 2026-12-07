import type { StoreDatabase } from "./store-database.js";
import { selectSpecificBestsellerRank } from "@amazon-monitor/shared";
import type { BsrRankHistory, BsrSourceType, ProductRanking } from "@amazon-monitor/shared";
import { sourceOwnershipClause } from "./bsr-history-queries.js";
import { mapBsrRankHistory, type BsrRankHistoryRow } from "./bsr-mappers.js";
import { parseJsonArray } from "./json-utils.js";
import { runDerivedStoreMaintenance, storeTablesFingerprint } from "./migration-utils.js";
import { buildWhere, whereEq, withTransaction } from "./sql-utils.js";

/**
 * 回填的输入是两张快照表，输出是 amazon_bsr_rank_history。
 * 门禁指纹只读索引/主键上的聚合，比全表重算（1.7 万类目快照 + 6.8k 条
 * keyword SERP 的 JSON 解析，约 390ms）便宜三个数量级。
 */
const bsrRankHistorySourceTables = [
  "amazon_bestseller_rank_snapshot",
  "amazon_keyword_serp_snapshot"
] as const;
const bsrRankHistoryMaintenanceKey = "derived_bsr_rank_history_v1";

/**
 * 从快照重建 BSR 历史。
 *
 * 这里刻意不做成 runStoreMigrationOnce：DB 的初始化要保留「历史表被清空/回退后，
 * 下一次 initSchema 能从快照自愈重建」的能力（pipeline.test.ts、category-intelligence.test.ts
 * 都依赖这条路径）。改为按「源表指纹 + 历史表行数」门禁：源快照有增减、或历史
 * 行被删除时照常重建，数据没变时跳过。
 */
export function backfillBsrRankHistory(db: StoreDatabase): void {
  runDerivedStoreMaintenance(
    db,
    bsrRankHistoryMaintenanceKey,
    () => storeTablesFingerprint(db, bsrRankHistorySourceTables),
    () => rebuildBsrRankHistory(db),
    () => readBsrRankHistoryRowCount(db)
  );
}

function readBsrRankHistoryRowCount(db: StoreDatabase): number {
  const row = db.prepare("SELECT COUNT(*) AS row_count FROM amazon_bsr_rank_history").get() as
    | { row_count: number | bigint }
    | undefined;
  return Number(row?.row_count ?? 0);
}

function rebuildBsrRankHistory(db: StoreDatabase): void {
  const categoryBackfill = db.prepare(
    `INSERT INTO amazon_bsr_rank_history
     (snapshot_date, source_type, source_id, source_name, marketplace, asin, title, brand, category,
      rank_no, rank_url, product_url, current_price, parent_rank, is_specific_rank)
     SELECT
      s.snapshot_date,
      'category_bestseller',
      s.category_id,
      s.category_name,
      s.marketplace,
      s.asin,
      COALESCE(s.title, s.asin),
      s.brand,
      s.category_name,
      s.rank_no,
      c.category_url,
      s.product_url,
      s.current_price,
      NULL,
      1
     FROM amazon_bestseller_rank_snapshot s
     LEFT JOIN amazon_bestseller_category_monitor c ON c.id = s.category_id
     WHERE s.asin IS NOT NULL AND s.category_name IS NOT NULL ON CONFLICT DO NOTHING`
  );
  const keywordRows = db
    .prepare(
      `SELECT keyword_id, keyword, marketplace, snapshot_date, asin, title, brand, product_url, current_price, bestseller_ranks_json
       FROM amazon_keyword_serp_snapshot
       WHERE asin IS NOT NULL AND bestseller_ranks_json IS NOT NULL AND bestseller_ranks_json <> ''`
    )
    .all() as Array<{
    keyword_id: number;
    keyword: string;
    marketplace: string;
    snapshot_date: string;
    asin: string;
    title: string | null;
    brand: string | null;
    product_url: string | null;
    current_price: number | null;
    bestseller_ranks_json: string | null;
  }>;
  const keywordBackfill = db.prepare(
    `INSERT INTO amazon_bsr_rank_history
     (snapshot_date, source_type, source_id, source_name, marketplace, asin, title, brand, category,
      rank_no, rank_url, product_url, current_price, parent_rank, is_specific_rank)
     VALUES (?, 'keyword_detail', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`
  );

  withTransaction(db, () => {
    categoryBackfill.run();
    for (const row of keywordRows) {
      const ranks = parseJsonArray<ProductRanking>(row.bestseller_ranks_json);
      const specific = selectSpecificBestsellerRank(ranks);
      const parentRank = ranks[0]?.rank ?? null;
      for (const rank of ranks) {
        if (!rank.category || !Number.isFinite(rank.rank) || rank.rank <= 0) {
          continue;
        }
        keywordBackfill.run(
          row.snapshot_date,
          row.keyword_id,
          row.keyword,
          row.marketplace,
          row.asin,
          row.title ?? row.asin,
          row.brand,
          rank.category,
          Math.floor(rank.rank),
          rank.url ?? null,
          row.product_url,
          row.current_price,
          parentRank,
          specific?.category === rank.category && specific.rank === rank.rank ? 1 : 0
        );
      }
    }
  });
}

export function listBsrRankHistoryRows(
  db: StoreDatabase,
  filter: { date: string; sourceType: BsrSourceType; sourceId?: number; category?: string }
): BsrRankHistory[] {
  const { sql: where, params } = buildWhere(
    whereEq("snapshot_date", filter.date),
    whereEq("source_type", filter.sourceType),
    whereEq("source_id", filter.sourceId),
    whereEq("category", filter.category)
  );
  return (
    db
      .prepare(
        `SELECT * FROM amazon_bsr_rank_history ${where}
         ORDER BY snapshot_date DESC, source_type, source_id, category, rank_no`
      )
      .all(...params) as unknown as BsrRankHistoryRow[]
  ).map(mapBsrRankHistory);
}

export function listUsableBsrRankHistoryRows(
  db: StoreDatabase,
  filter: { date: string; sourceType?: BsrSourceType; sourceId?: number; category?: string; orgId?: number }
): BsrRankHistory[] {
  const { sql: where, params } = buildWhere(
    whereEq("h.snapshot_date", filter.date),
    whereEq("h.source_type", filter.sourceType),
    whereEq("h.source_id", filter.sourceId),
    whereEq("h.category", filter.category),
    sourceOwnershipClause("h", filter.orgId),
    {
      clause: `(h.source_type <> 'category_bestseller' OR EXISTS (
        SELECT 1
        FROM amazon_bsr_snapshot_quality q
        WHERE q.snapshot_date = h.snapshot_date
          AND q.source_type = h.source_type
          AND q.source_id = h.source_id
          AND q.category = h.category
          AND q.quality_status = 'ok'
      ))`
    }
  );
  return (
    db
      .prepare(
        `SELECT h.* FROM amazon_bsr_rank_history h ${where}
         ORDER BY h.snapshot_date DESC, h.source_type, h.source_id, h.category, h.rank_no`
      )
      .all(...params) as unknown as BsrRankHistoryRow[]
  ).map(mapBsrRankHistory);
}
