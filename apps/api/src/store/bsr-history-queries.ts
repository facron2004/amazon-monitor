import type { StoreDatabase, StoreValue } from "./store-database.js";
import type { BsrRankHistory, BsrSourceType } from "@amazon-monitor/shared";
import { mapBsrRankHistory, type BsrRankHistoryRow } from "./bsr-mappers.js";
import { jsonArraySql } from "./sql-utils.js";

export function sourceOwnershipClause(alias: "h" | "q" | "i", orgId?: number) {
  if (orgId === undefined) return undefined;
  return {
    clause: `((${alias}.source_type = 'keyword_detail' AND EXISTS (
      SELECT 1 FROM amazon_keyword_monitor km WHERE km.id = ${alias}.source_id AND km.org_id = ?
    )) OR (${alias}.source_type = 'category_bestseller' AND EXISTS (
      SELECT 1 FROM amazon_bestseller_category_monitor cm WHERE cm.id = ${alias}.source_id AND cm.org_id = ?
    )))`,
    params: [orgId, orgId],
  };
}

export function previousUsableBsrDate(
  db: StoreDatabase,
  filter: { beforeDate: string; sourceType?: BsrSourceType; sourceId?: number; category?: string }
): string | null {
  const clauses = [
    "h.snapshot_date < ?",
    `(h.source_type <> 'category_bestseller' OR EXISTS (
      SELECT 1
      FROM amazon_bsr_snapshot_quality q
      WHERE q.snapshot_date = h.snapshot_date
        AND q.source_type = h.source_type
        AND q.source_id = h.source_id
        AND q.category = h.category
        AND q.quality_status = 'ok'
    ))`
  ];
  const params: StoreValue[] = [filter.beforeDate];
  if (filter.sourceType !== undefined) {
    clauses.push("h.source_type = ?");
    params.push(filter.sourceType);
  }
  if (filter.sourceId !== undefined) {
    clauses.push("h.source_id = ?");
    params.push(filter.sourceId);
  }
  if (filter.category !== undefined) {
    clauses.push("h.category = ?");
    params.push(filter.category);
  }
  const row = db
    .prepare(`SELECT MAX(h.snapshot_date) AS snapshot_date FROM amazon_bsr_rank_history h WHERE ${clauses.join(" AND ")}`)
    .get(...params) as { snapshot_date: string | null } | undefined;
  return row?.snapshot_date ?? null;
}

export function hasEarlierBsrHistory(
  db: StoreDatabase,
  filter: { beforeDate: string; sourceType?: BsrSourceType; sourceId?: number; category?: string }
): boolean {
  const clauses = ["snapshot_date < ?"];
  const params: StoreValue[] = [filter.beforeDate];
  if (filter.sourceType !== undefined) {
    clauses.push("source_type = ?");
    params.push(filter.sourceType);
  }
  if (filter.sourceId !== undefined) {
    clauses.push("source_id = ?");
    params.push(filter.sourceId);
  }
  if (filter.category !== undefined) {
    clauses.push("category = ?");
    params.push(filter.category);
  }
  const row = db
    .prepare(`SELECT 1 AS has_history FROM amazon_bsr_rank_history WHERE ${clauses.join(" AND ")} LIMIT 1`)
    .get(...params) as { has_history: number } | undefined;
  return Boolean(row);
}

export function findBsrRankChangeBaselines(
  db: StoreDatabase,
  beforeDate: string,
  scopes: Array<Pick<BsrRankHistory, "sourceType" | "sourceId" | "category">>,
  orgId?: number
): Map<string, { previousDate: string | null; hasEarlierHistory: boolean; ranks: BsrRankHistory[] }> {
  const scopeParams = scopes.map(({ sourceType, sourceId, category }) => ({ sourceType, sourceId, category }));
  const ownership = sourceOwnershipClause("h", orgId);
  const hasSourceIds = scopes.some(({ sourceId }) => sourceId !== null);
  const hasLegacyScopes = scopes.some(({ sourceId }) => sourceId === null);
  // PostgreSQL can use source_id in the index condition for equality and IS NULL.
  const matchSourceId = (alias: "s" | "b") => {
    const sourceId = `${alias}.source_id`;
    if (db.dialect === "postgres") {
      if (!hasLegacyScopes) return `h.source_id = ${sourceId}`;
      if (!hasSourceIds) return "h.source_id IS NULL";
    }
    return `h.source_id IS NOT DISTINCT FROM ${sourceId}`;
  };
  // For category scopes, seek recent complete days in the quality index before probing rank history.
  const rows = db
    .prepare(
      `WITH scopes AS (
         SELECT CAST(? AS text) AS before_date, value ->> 'sourceType' AS source_type,
           CAST(value ->> 'sourceId' AS bigint) AS source_id, value ->> 'category' AS category
         FROM ${jsonArraySql(db, "?", true)}
       ), baselines AS MATERIALIZED (
         SELECT s.*, CASE WHEN s.source_type = 'category_bestseller' THEN (
           SELECT q.snapshot_date FROM amazon_bsr_snapshot_quality q
           WHERE q.source_type = s.source_type AND q.source_id = s.source_id
             AND q.category = s.category AND q.quality_status = 'ok' AND q.snapshot_date < s.before_date
             AND EXISTS (
               SELECT 1 FROM amazon_bsr_rank_history h
               WHERE h.source_type = q.source_type AND h.source_id = q.source_id
                 AND h.category = q.category AND h.snapshot_date = q.snapshot_date
             )
           ORDER BY q.snapshot_date DESC LIMIT 1
         ) ELSE (
           SELECT h.snapshot_date FROM amazon_bsr_rank_history h
           WHERE h.source_type = s.source_type AND ${matchSourceId("s")}
             AND h.category = s.category AND h.snapshot_date < s.before_date
           ORDER BY h.snapshot_date DESC LIMIT 1
         ) END AS previous_date
         FROM scopes s
       )
       SELECT b.source_type AS baseline_source_type, b.source_id AS baseline_source_id,
         b.category AS baseline_category, b.previous_date,
         CASE
           WHEN b.previous_date IS NOT NULL THEN 1
           WHEN b.source_type = 'category_bestseller' AND EXISTS (
             SELECT 1 FROM amazon_bsr_rank_history h
             WHERE h.source_type = b.source_type AND ${matchSourceId("b")}
               AND h.category = b.category AND h.snapshot_date < b.before_date
           ) THEN 1
           ELSE 0
         END AS has_earlier_history,
         h.*
       FROM baselines b
       LEFT JOIN amazon_bsr_rank_history h
         ON h.source_type = b.source_type AND h.snapshot_date = b.previous_date AND h.category = b.category
         AND ${matchSourceId("b")}
         ${ownership ? `AND ${ownership.clause}` : ""}
       ORDER BY h.snapshot_date DESC, h.source_type, h.source_id, h.category, h.rank_no`
    )
    .all(beforeDate, JSON.stringify(scopeParams), ...(ownership?.params ?? [])) as unknown as Array<{
      baseline_source_type: BsrSourceType;
      baseline_source_id: number | null;
      baseline_category: string;
      previous_date: string | null;
      has_earlier_history: number;
    } & (BsrRankHistoryRow | { id: null })>;

  const baselines = new Map<string, { previousDate: string | null; hasEarlierHistory: boolean; ranks: BsrRankHistory[] }>();
  for (const row of rows) {
    const key = [row.baseline_source_type, row.baseline_source_id ?? "", row.baseline_category].join("|");
    let baseline = baselines.get(key);
    if (!baseline) {
      baseline = { previousDate: row.previous_date, hasEarlierHistory: row.has_earlier_history === 1, ranks: [] };
      baselines.set(key, baseline);
    }
    if (row.id !== null) baseline.ranks.push(mapBsrRankHistory(row));
  }
  return baselines;
}
