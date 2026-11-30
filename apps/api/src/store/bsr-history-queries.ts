import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { BsrRankHistory, BsrSourceType } from "@amazon-monitor/shared";

export interface BsrHistoryScopeFilter {
  sourceType?: BsrSourceType;
  sourceId?: number;
  category?: string;
}

export function previousUsableBsrDate(
  db: DatabaseSync,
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
  const params: SQLInputValue[] = [filter.beforeDate];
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
  db: DatabaseSync,
  filter: { beforeDate: string; sourceType?: BsrSourceType; sourceId?: number; category?: string }
): boolean {
  const clauses = ["snapshot_date < ?"];
  const params: SQLInputValue[] = [filter.beforeDate];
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
  db: DatabaseSync,
  beforeDate: string,
  scopes: Array<Pick<BsrRankHistory, "sourceType" | "sourceId" | "category">>
): Map<string, { previousDate: string | null; hasEarlierHistory: boolean }> {
  const scopeParams = scopes.map(({ sourceType, sourceId, category }) => ({ sourceType, sourceId, category }));
  // For category scopes, seek recent complete days in the quality index before probing rank history.
  const rows = db
    .prepare(
      `WITH scopes AS (
         SELECT ? AS before_date, value ->> 'sourceType' AS source_type,
           value ->> 'sourceId' AS source_id, value ->> 'category' AS category
         FROM json_each(?)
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
           WHERE h.source_type = s.source_type AND h.source_id IS s.source_id
             AND h.category = s.category AND h.snapshot_date < s.before_date
           ORDER BY h.snapshot_date DESC LIMIT 1
         ) END AS previous_date
         FROM scopes s
       )
       SELECT b.source_type, b.source_id, b.category, b.previous_date,
         CASE
           WHEN b.previous_date IS NOT NULL THEN 1
           WHEN b.source_type = 'category_bestseller' THEN EXISTS (
             SELECT 1 FROM amazon_bsr_rank_history h
             WHERE h.source_type = b.source_type AND h.source_id IS b.source_id
               AND h.category = b.category AND h.snapshot_date < b.before_date
           )
           ELSE 0
         END AS has_earlier_history
       FROM baselines b`
    )
    .all(beforeDate, JSON.stringify(scopeParams)) as Array<{
    source_type: BsrSourceType;
    source_id: number | null;
    category: string;
    previous_date: string | null;
    has_earlier_history: number;
  }>;

  return new Map(rows.map((row) => [
    [row.source_type, row.source_id ?? "", row.category].join("|"),
    { previousDate: row.previous_date, hasEarlierHistory: row.has_earlier_history === 1 }
  ]));
}
