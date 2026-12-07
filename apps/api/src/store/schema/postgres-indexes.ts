import type { StoreDatabase } from "../store-database.js";
import { withTransaction } from "../sql-utils.js";

/**
 * PostgreSQL-only supporting indexes.
 *
 * SQLite's schema is the source of truth for the tables (`store/schema/*.ts`
 * feeds `postgres-schema.sql`), so indexes that exist purely to make a
 * PostgreSQL execution plan good live here and are applied at boot by
 * `openServiceStore`.
 *
 * Every statement is `IF NOT EXISTS` and is safe to re-run on every start. They
 * are deliberately plain `CREATE INDEX` (not `CONCURRENTLY`): the boot path runs
 * inside the schema-initialisation transaction, and these tables are small at
 * first-boot time. For a large existing deployment, create them by hand with
 * `CONCURRENTLY` before rolling out — each `sql` below is exactly what to run.
 *
 * Evidence for every index is in `docs/POSTGRES_SQL_AUDIT.md`.
 */
export interface PostgresIndexDefinition {
  readonly name: string;
  readonly sql: string;
  readonly rationale: string;
}

export const postgresIndexDefinitions: readonly PostgresIndexDefinition[] = [
  {
    name: "idx_bestseller_market_norm",
    rationale:
      "whereMarketplace() compares LOWER(REPLACE(col,'www.','')), which no plain index can serve. " +
      "Measured on 30k rows: 42.49 ms seq/bitmap scan + sort -> 4.50 ms index scan backward.",
    sql: `CREATE INDEX IF NOT EXISTS idx_bestseller_market_norm
      ON amazon_bestseller_rank_snapshot (lower(replace(marketplace, 'www.', '')), snapshot_date, category_id, rank_no)`,
  },
  {
    name: "idx_serp_market_norm",
    rationale: "Same predicate on the SERP snapshot table. Measured on 8k rows: 22.45 ms -> 2.10 ms.",
    sql: `CREATE INDEX IF NOT EXISTS idx_serp_market_norm
      ON amazon_keyword_serp_snapshot (lower(replace(marketplace, 'www.', '')), snapshot_date DESC, keyword_id, absolute_rank)`,
  },
  {
    name: "idx_review_docs_market_norm",
    rationale: "listReviewDocuments scope. Measured on 20k rows: 7.79 ms seq scan (13 334 rows removed) -> 0.14 ms.",
    sql: `CREATE INDEX IF NOT EXISTS idx_review_docs_market_norm
      ON competitor_review_documents (org_id, lower(replace(marketplace, 'www.', '')), source_type, reviewed_at DESC, id DESC)`,
  },
  {
    name: "idx_insight_feed_order",
    rationale:
      "The insight feed sorts by event_date DESC, level rank, score_total DESC, updated_at DESC, id; " +
      "without this the planner does an Incremental Sort over every candidate row. Deep page measured 94.51 ms -> 26.05 ms.",
    sql: `CREATE INDEX IF NOT EXISTS idx_insight_feed_order
      ON insight_events (org_id, event_date DESC,
                         (CASE event_level WHEN 'P0' THEN 3 WHEN 'P1' THEN 2 ELSE 1 END) DESC,
                         score_total DESC, updated_at DESC, id)`,
  },
  {
    name: "idx_insight_tags_gin",
    rationale:
      "attributionTag/strategyTag filters now use jsonb containment (@>). Without GIN the rewrite still scans; " +
      "with it the filter becomes a bitmap index scan: 360.30 ms -> 0.08 ms on 20k events.",
    sql: `CREATE INDEX IF NOT EXISTS idx_insight_tags_gin
      ON insight_events USING gin ((attribution_tags_json::jsonb) jsonb_path_ops)`,
  },
  {
    name: "idx_insight_evidence_tags_gin",
    rationale: "The same containment filter applied to evidence_json -> 'strategyTags'.",
    sql: `CREATE INDEX IF NOT EXISTS idx_insight_evidence_tags_gin
      ON insight_events USING gin (((evidence_json::jsonb) -> 'strategyTags') jsonb_path_ops)`,
  },
];

/**
 * Create the PostgreSQL-only indexes, isolating each one.
 *
 * A single bad row (invalid JSON text) can make an expression index fail. That
 * must degrade to "index missing + warning", never to "service does not start",
 * so each statement runs inside its own savepoint and a failure is reported
 * through `warn` instead of aborting the boot transaction.
 */
export function applyPostgresIndexes(db: StoreDatabase, warn: (message: string) => void = () => undefined): string[] {
  const failures: string[] = [];
  for (const definition of postgresIndexDefinitions) {
    try {
      withTransaction(db, () => db.exec(definition.sql));
    } catch (error) {
      const message = `${definition.name}: ${error instanceof Error ? error.message : String(error)}`;
      failures.push(message);
      warn(`Skipped PostgreSQL index ${message}`);
    }
  }
  return failures;
}
