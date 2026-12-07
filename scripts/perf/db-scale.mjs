// Reports row counts for the tables that drive the read APIs.
// Usage: node scripts/perf/db-scale.mjs [dbPath]
import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const dbPath = process.argv[2] ?? "data/amazon-monitor.sqlite";
const db = new DatabaseSync(dbPath, { readOnly: true });

const tables = db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .all()
  .map((row) => row.name);

const known = new Set([
  "amazon_keyword_monitor",
  "amazon_bestseller_category_monitor",
  "amazon_keyword_serp_snapshot",
  "amazon_bestseller_rank_snapshot",
  "amazon_bsr_rank_history",
  "amazon_product_price_history",
  "amazon_competitor_daily_change",
  "amazon_alert_log",
  "amazon_competitor_signal_log",
  "amazon_competitor_pool",
  "amazon_collect_task_log",
  "amazon_collect_job_queue",
  "insight_events",
  "tasks",
  "own_products",
  "own_product_daily_metrics",
  "sp_api_sales_traffic_daily",
  "ai_runs",
  "amazon_brand_matrix_snapshot",
  "amazon_competitor_activity_event",
  "amazon_competitor_action_insight",
  "own_product_reviews"
]);

const rows = [];
for (const table of tables) {
  if (!known.has(table)) continue;
  const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
  rows.push([table, n]);
}
rows.sort((a, b) => b[1] - a[1]);

const size = statSync(dbPath).size;
console.log(JSON.stringify({
  dbPath,
  sizeMb: Math.round((size / 1024 / 1024) * 10) / 10,
  tableCount: tables.length,
  tables: Object.fromEntries(rows)
}, null, 2));
db.close();
