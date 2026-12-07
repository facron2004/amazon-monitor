import type { DatabaseSync } from "node:sqlite";
import { ensureColumn, resetEnsureColumnCache } from "./migration-utils.js";
import { withTransaction } from "./sql-utils.js";

export function migrateKeywordOperationalOrganizationScope(db: DatabaseSync): void {
  ensureColumn(db, "amazon_competitor_daily_change", "org_id", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "amazon_alert_log", "org_id", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "amazon_daily_report", "org_id", "INTEGER NOT NULL DEFAULT 1");
  migrateDailyReportTable(db);
  recreateOperationalIndexes(db);
}

function migrateDailyReportTable(db: DatabaseSync): void {
  if (hasOrganizationUniqueKey(db, "amazon_daily_report", ["org_id", "report_date", "keyword"])) return;
  withTransaction(db, () => {
    db.exec(`
      ALTER TABLE amazon_daily_report RENAME TO amazon_daily_report_legacy_org_scope;
      CREATE TABLE amazon_daily_report (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        org_id INTEGER NOT NULL DEFAULT 1 REFERENCES organizations(id),
        report_date TEXT NOT NULL,
        keyword TEXT NOT NULL,
        markdown TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(org_id, report_date, keyword)
      );
      INSERT INTO amazon_daily_report (id, org_id, report_date, keyword, markdown, created_at, updated_at)
      SELECT id, COALESCE(org_id, 1), report_date, keyword, markdown, created_at, updated_at
      FROM amazon_daily_report_legacy_org_scope;
      DROP TABLE amazon_daily_report_legacy_org_scope;
    `);
  });
  // 表被重建过，ensureColumn 的列集合缓存要作废。
  resetEnsureColumnCache(db);
}

/**
 * 运营域索引的期望形态。列顺序（org_id 打头）就是这次迁移要达成的目标，
 * 因此可以直接拿它当「索引是否已达标」的判据。
 */
const operationalIndexSpecs = [
  { name: "idx_asin_keyword_date", table: "amazon_competitor_daily_change", columns: ["org_id", "asin", "keyword", "snapshot_date"] },
  { name: "idx_daily_change_activity_calendar", table: "amazon_competitor_daily_change", columns: ["org_id", "asin", "marketplace", "snapshot_date"] },
  { name: "idx_daily_change_date_keyword", table: "amazon_competitor_daily_change", columns: ["org_id", "snapshot_date", "keyword", "created_at", "id"] },
  { name: "idx_alert_date", table: "amazon_alert_log", columns: ["org_id", "alert_date"] },
  { name: "idx_alert_date_status", table: "amazon_alert_log", columns: ["org_id", "alert_date", "status", "created_at", "id"] },
  { name: "idx_alert_date_keyword_status", table: "amazon_alert_log", columns: ["org_id", "alert_date", "keyword", "status", "created_at", "id"] },
  { name: "idx_alert_asin", table: "amazon_alert_log", columns: ["org_id", "asin"] },
  { name: "idx_alert_type", table: "amazon_alert_log", columns: ["org_id", "alert_type"] }
] as const;

/**
 * DROP+CREATE 这 8 个索引在真实库上要重建 daily_change（7.4k 行）和
 * alert_log（6.1k 行）的全部索引，约 110ms；索引形态已经达标时纯属浪费。
 * 达标判据直接看 sqlite_master + PRAGMA index_info（各约 0.01ms）。
 */
function recreateOperationalIndexes(db: DatabaseSync): void {
  if (operationalIndexesAreCurrent(db)) {
    return;
  }
  db.exec(`
    DROP INDEX IF EXISTS idx_asin_keyword_date;
    DROP INDEX IF EXISTS idx_daily_change_activity_calendar;
    DROP INDEX IF EXISTS idx_daily_change_date_keyword;
    DROP INDEX IF EXISTS idx_alert_date;
    DROP INDEX IF EXISTS idx_alert_date_status;
    DROP INDEX IF EXISTS idx_alert_date_keyword_status;
    DROP INDEX IF EXISTS idx_alert_asin;
    DROP INDEX IF EXISTS idx_alert_type;
    CREATE INDEX idx_asin_keyword_date ON amazon_competitor_daily_change(org_id, asin, keyword, snapshot_date);
    CREATE INDEX idx_daily_change_activity_calendar ON amazon_competitor_daily_change(org_id, asin, marketplace, snapshot_date);
    CREATE INDEX idx_daily_change_date_keyword ON amazon_competitor_daily_change(org_id, snapshot_date, keyword, created_at DESC, id DESC);
    CREATE INDEX idx_alert_date ON amazon_alert_log(org_id, alert_date);
    CREATE INDEX idx_alert_date_status ON amazon_alert_log(org_id, alert_date, status, created_at DESC, id DESC);
    CREATE INDEX idx_alert_date_keyword_status ON amazon_alert_log(org_id, alert_date, keyword, status, created_at DESC, id DESC);
    CREATE INDEX idx_alert_asin ON amazon_alert_log(org_id, asin);
    CREATE INDEX idx_alert_type ON amazon_alert_log(org_id, alert_type);
  `);
}

function operationalIndexesAreCurrent(db: DatabaseSync): boolean {
  const names = operationalIndexSpecs.map((spec) => spec.name);
  const placeholders = names.map(() => "?").join(", ");
  const rows = db
    .prepare(`SELECT name, tbl_name AS table_name FROM sqlite_master WHERE type = 'index' AND name IN (${placeholders})`)
    .all(...names) as Array<{ name: string; table_name: string }>;
  if (rows.length !== operationalIndexSpecs.length) {
    return false;
  }
  const indexTables = new Map(rows.map((row) => [row.name, row.table_name]));
  return operationalIndexSpecs.every((spec) => {
    if (indexTables.get(spec.name) !== spec.table) {
      return false;
    }
    const columns = db.prepare(`PRAGMA index_info(${spec.name})`).all() as Array<{ name: string | null }>;
    return columns.map((column) => column.name).join(",") === spec.columns.join(",");
  });
}

function hasOrganizationUniqueKey(db: DatabaseSync, table: string, expected: string[]): boolean {
  const indexes = db.prepare(`PRAGMA index_list(${table})`).all() as Array<{ name: string; unique: number }>;
  return indexes.some((index) => {
    if (index.unique !== 1) return false;
    const columns = db.prepare(`PRAGMA index_info(${index.name})`).all() as Array<{ name: string }>;
    return columns.map((column) => column.name).join(",") === expected.join(",");
  });
}
