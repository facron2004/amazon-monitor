import type { StoreDatabase } from "./store-database.js";
import { mapBsrRankHistory, mapBsrSnapshotQuality, type BsrRankHistoryRow, type BsrSnapshotQualityRow } from "./bsr-mappers.js";
import { findBsrRankChangeBaselines, sourceOwnershipClause } from "./bsr-history-queries.js";
import { buildBsrRankChanges, compareBsrRankChanges, groupBsrHistoryByScope } from "./bsr-rank-changes.js";
import { mapActionInsight, type ActionInsightRow } from "./competitor-mappers.js";
import {
  listUsableBsrRankHistoryRows,
  replaceCompetitorActionInsightsForScope,
  upsertBsrSnapshotQuality,
  upsertBsrSnapshotQualityForScope
} from "./migrations.js";
import { buildWhere, clampLimit, clampOffset, insertRowsInBatches, whereEq, whereGte, whereLte, withTransaction } from "./sql-utils.js";
import type { Store } from "./types.js";

type BsrStoreMethods = Pick<
  Store,
  | "replaceBsrRankHistoryForDate"
  | "listBsrRankHistory"
  | "listBsrRankChanges"
  | "listBsrSnapshotQuality"
  | "getBsrQualitySummary"
  | "recordBsrSnapshotQuality"
  | "replaceCompetitorActionInsights"
  | "listCompetitorActionInsights"
>;

export function createBsrStore(db: StoreDatabase): BsrStoreMethods {
  return {
    replaceBsrRankHistoryForDate(input) {
      withTransaction(db, () => {
        db.prepare("DELETE FROM amazon_bsr_rank_history WHERE source_type = ? AND source_id = ? AND snapshot_date = ?").run(
          input.sourceType,
          input.sourceId,
          input.date
        );
        insertRowsInBatches(db,
          `INSERT INTO amazon_bsr_rank_history
           (snapshot_date, source_type, source_id, source_name, marketplace, asin, title, brand, category,
            rank_no, rank_url, product_url, current_price, parent_rank, is_specific_rank)`,
          input.items,
          (item) => [
            item.snapshotDate, item.sourceType, item.sourceId, item.sourceName, item.marketplace,
            item.asin, item.title, item.brand, item.category, item.rank, item.rankUrl,
            item.productUrl, item.currentPrice, item.parentRank,
            item.isSpecificRank ? 1 : 0
          ],
          {
            sql: `ON CONFLICT(snapshot_date, source_type, source_id, asin, category) DO UPDATE SET
              source_name = excluded.source_name,
              marketplace = excluded.marketplace,
              title = excluded.title,
              brand = excluded.brand,
              rank_no = excluded.rank_no,
              rank_url = excluded.rank_url,
              product_url = excluded.product_url,
              current_price = excluded.current_price,
              parent_rank = excluded.parent_rank,
              is_specific_rank = excluded.is_specific_rank`,
            key: (item) => item.sourceId === null ? null :
              JSON.stringify([item.snapshotDate, item.sourceType, item.sourceId, item.asin, item.category])
          }
        );
        upsertBsrSnapshotQualityForScope(db, input.sourceType, input.sourceId, input.date);
      });
    },

    listBsrRankHistory(filter = {}) {
      const { sql: where, params } = buildWhere(
        sourceOwnershipClause("h", filter.orgId),
        whereEq("h.snapshot_date", filter.date),
        whereEq("h.source_type", filter.sourceType),
        whereEq("h.source_id", filter.sourceId),
        whereEq("h.category", filter.category),
        whereEq("h.asin", filter.asin)
      );
      const clamped = clampLimit(filter.limit);
      const offset = clampOffset(filter.offset);
      const pagination = clamped > 0
        ? (offset > 0 ? `LIMIT ${clamped} OFFSET ${offset}` : `LIMIT ${clamped}`)
        : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
      return (
        db
          .prepare(
            `SELECT h.* FROM amazon_bsr_rank_history h ${where}
             ORDER BY h.snapshot_date DESC, h.source_type, h.source_id, h.category, h.rank_no
             ${pagination}`
          )
          .all(...params) as unknown as BsrRankHistoryRow[]
      ).map(mapBsrRankHistory);
    },

    listBsrRankChanges(filter) {
      const today = listUsableBsrRankHistoryRows(db, {
        date: filter.date,
        sourceType: filter.sourceType,
        sourceId: filter.sourceId,
        category: filter.category,
        orgId: filter.orgId,
      });
      if (today.length === 0) {
        return [];
      }

      const todayGroups = groupBsrHistoryByScope(today);
      const baselines = findBsrRankChangeBaselines(db, filter.date, Array.from(todayGroups.values(), ([scope]) => scope), filter.orgId);

      const includeUnchanged = filter.includeUnchanged !== false;
      const changes = Array.from(todayGroups.entries()).flatMap(([scopeKey, currentScopeItems]) => {
        const baseline = baselines.get(scopeKey);
        const previousDate = baseline?.previousDate ?? null;

        // If no previous usable date but earlier history exists, the data is not usable
        if (previousDate === null && baseline?.hasEarlierHistory) {
          return [];
        }

        return buildBsrRankChanges(filter.date, previousDate, currentScopeItems, baseline?.ranks ?? [], includeUnchanged);
      });
      changes.sort(compareBsrRankChanges);
      const offset = clampOffset(filter.offset);
      const limit = clampLimit(filter.limit);
      // `clampLimit` 契约：0 = 调用方没给上限。老的 `filter.limit ? slice : changes`
      // 在 limit=0 时连同 `offset` 一起丢弃（`/api/bsr/changes?offset=N` 静默失效），
      // 在 limit<0 时又变成空页 —— 两处都和 `clampLimit` 自己的口径相反。
      return limit > 0 ? changes.slice(offset, offset + limit) : changes.slice(offset);
    },

    getBsrQualitySummary(days, orgId) {
      const clampedDays = Math.min(90, Math.max(1, Math.floor(days)));
      const startDate = new Date(Date.now() - (clampedDays - 1) * 86_400_000).toISOString().slice(0, 10);
      const { sql: where, params } = buildWhere(
        sourceOwnershipClause("q", orgId),
        whereGte("q.snapshot_date", startDate)
      );
      const rows = db
        .prepare(
          `SELECT q.quality_status AS status, COUNT(*) AS total
           FROM amazon_bsr_snapshot_quality q ${where}
           GROUP BY q.quality_status`
        )
        .all(...params) as unknown as Array<{ status: string; total: number }>;
      const summary = { ok: 0, partial: 0, empty: 0, total: 0 };
      for (const row of rows) {
        const count = Number(row.total ?? 0);
        summary.total += count;
        if (row.status === "ok") summary.ok += count;
        else if (row.status === "partial") summary.partial += count;
        else if (row.status === "empty") summary.empty += count;
      }
      return summary;
    },

    listBsrSnapshotQuality(filter = {}) {
      const { sql: where, params } = buildWhere(
        sourceOwnershipClause("q", filter.orgId),
        whereEq("q.snapshot_date", filter.date),
        whereGte("q.snapshot_date", filter.startDate),
        whereLte("q.snapshot_date", filter.endDate),
        whereEq("q.source_type", filter.sourceType),
        whereEq("q.source_id", filter.sourceId),
        whereEq("q.category", filter.category),
        whereEq("q.quality_status", filter.qualityStatus)
      );
      const clamped = clampLimit(filter.limit);
      const offset = clampOffset(filter.offset);
      const pagination = clamped > 0
        ? (offset > 0 ? `LIMIT ${clamped} OFFSET ${offset}` : `LIMIT ${clamped}`)
        : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
      const orderBy = filter.qualityStatus
        ? "ORDER BY snapshot_date DESC, source_type, source_id, category"
        : `ORDER BY snapshot_date DESC,
              CASE quality_status WHEN 'partial' THEN 1 WHEN 'empty' THEN 2 ELSE 3 END,
              source_type,
              source_id,
              category`;
      return (
        db
          .prepare(
            `SELECT q.* FROM amazon_bsr_snapshot_quality q ${where}
             ${orderBy}
             ${pagination}`
          )
          .all(...params) as unknown as BsrSnapshotQualityRow[]
      ).map(mapBsrSnapshotQuality);
    },

    recordBsrSnapshotQuality(input) {
      upsertBsrSnapshotQuality(db, input, { preserveExistingOk: true });
    },

    replaceCompetitorActionInsights(input) {
      replaceCompetitorActionInsightsForScope(db, input);
    },

    listCompetitorActionInsights(filter = {}) {
      const { sql: where, params } = buildWhere(
        sourceOwnershipClause("i", filter.orgId),
        whereEq("i.insight_date", filter.date),
        whereEq("i.source_type", filter.sourceType),
        whereEq("i.source_id", filter.sourceId),
        whereEq("i.category", filter.category),
        whereEq("i.asin", filter.asin),
        whereEq("i.brand", filter.brand),
        whereEq("i.insight_type", filter.insightType)
      );
      const clamped = clampLimit(filter.limit);
      const offset = clampOffset(filter.offset);
      const pagination = clamped > 0
        ? (offset > 0 ? `LIMIT ${clamped} OFFSET ${offset}` : `LIMIT ${clamped}`)
        : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
      return (
        db
          .prepare(
            `SELECT i.* FROM amazon_competitor_action_insight i ${where}
             ORDER BY insight_date DESC,
              CASE confidence WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END DESC,
              COALESCE(current_rank, previous_rank, 999999) ASC,
              insight_type,
              COALESCE(asin, brand, '')
             ${pagination}`
          )
          .all(...params) as unknown as ActionInsightRow[]
      ).map(mapActionInsight);
    }
  };
}
