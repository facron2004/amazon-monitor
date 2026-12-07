import type { StoreDatabase } from "./store-database.js";

/**
 * Current schema version. Bump this when adding new migrations.
 */
export const SCHEMA_VERSION = 2;

/**
 * 标识符合法性校验：DDL 语句无法使用 ? 参数绑定，插值前必须确保
 * table/column 是纯标识符，防止未来调用方误传用户输入造成注入。
 */
const sqlIdentifierPattern = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertSqlIdentifier(name: string, kind: "table" | "column"): void {
  if (!sqlIdentifierPattern.test(name)) {
    throw new Error(`Invalid SQL ${kind} identifier: ${JSON.stringify(name)}`);
  }
}

/**
 * 单次 initSchema 内的表列集合缓存，避免约 100 次 ensureColumn 各自做一遍
 * sqlite_master + PRAGMA table_info。
 *
 * 只缓存「表已存在」的列集合：createTables 之前对尚未建出的表调用 ensureColumn
 * 不写负缓存，因此同一次 initSchema 内建表后仍能拿到真实列集合。
 * 缓存挂在 db 实例上，不同数据库（含各测试的 :memory: 库）互不影响；
 * initSchema 入口用 resetEnsureColumnCache 清空，避免同一连接二次初始化读到旧列集合。
 */
const tableColumnCaches = new WeakMap<StoreDatabase, Map<string, Set<string>>>();

export function resetEnsureColumnCache(db: StoreDatabase): void {
  tableColumnCaches.delete(db);
}

function readCachedTableColumns(db: StoreDatabase, table: string): Set<string> | null {
  let cache = tableColumnCaches.get(db);
  if (!cache) {
    cache = new Map();
    tableColumnCaches.set(db, cache);
  }
  const cached = cache.get(table);
  if (cached) {
    return cached;
  }
  const columns = new Set(tableColumns(db, table));
  if (columns.size === 0) {
    return null;
  }
  cache.set(table, columns);
  return columns;
}

/**
 * Column names of `table`, or an empty list when it does not exist.
 *
 * `PRAGMA table_info` is SQLite-only; PostgreSQL needs the catalog. Both paths
 * answer the same question in one round trip, because `ensureColumn` runs about
 * a hundred times per `initSchema`.
 */
function tableColumns(db: StoreDatabase, table: string): string[] {
  if (db.dialect === "postgres") {
    const rows = db
      .prepare(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = ?
         ORDER BY ordinal_position`
      )
      .all(table) as Array<{ column_name: string }>;
    return rows.map((row) => row.column_name);
  }
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

export function ensureColumn(db: StoreDatabase, table: string, column: string, definition: string): void {
  assertSqlIdentifier(table, "table");
  assertSqlIdentifier(column, "column");
  const columns = readCachedTableColumns(db, table);
  if (!columns || columns.has(column)) {
    return;
  }
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  columns.add(column);
}

/**
 * Upsert one metadata row.
 *
 * `INSERT OR REPLACE` is SQLite-only; `ON CONFLICT ... DO UPDATE` is understood
 * by both engines and keeps the same "last writer wins" result without the
 * delete-then-insert side effects of the SQLite shorthand.
 */
const metadataUpsertSql = `INSERT INTO amazon_schema_metadata (metadata_key, metadata_value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT (metadata_key) DO UPDATE SET
       metadata_value = excluded.metadata_value,
       updated_at = excluded.updated_at`;

export function runStoreMigrationOnce(db: StoreDatabase, key: string, work: () => void): void {
  const existing = db.prepare("SELECT metadata_value FROM amazon_schema_metadata WHERE metadata_key = ?").get(key);
  if (existing) {
    return;
  }
  work();
  db.prepare(metadataUpsertSql).run(key, "done", new Date().toISOString());
}

export function getSchemaVersion(db: StoreDatabase): number {
  const row = db.prepare("SELECT metadata_value FROM amazon_schema_metadata WHERE metadata_key = ?").get("schema_version") as { metadata_value: string } | undefined;
  return row ? Number(row.metadata_value) : 0;
}

export function setSchemaVersion(db: StoreDatabase, version: number): void {
  // 每次启动都写一遍 schema_version 是一次无意义的写事务（约 0.4ms 加一次
  // WAL 提交）；版本没变就直接跳过。
  if (getSchemaVersion(db) === version) {
    return;
  }
  db.prepare(metadataUpsertSql).run("schema_version", String(version), new Date().toISOString());
}

/** 元数据表由 createTables 建出；裸建库的单元测试可能没有它。 */
function hasSchemaMetadataTable(db: StoreDatabase): boolean {
  if (db.dialect === "postgres") {
    const row = db.prepare("SELECT to_regclass('amazon_schema_metadata') AS table_name").get();
    return typeof row?.table_name === "string";
  }
  return db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = 'amazon_schema_metadata'").get() !== undefined;
}

/**
 * 读取 amazon_schema_metadata 里的一项。元数据表缺失时返回 undefined，
 * 让调用方按「从未记录过」处理（裸建库的迁移单测就是这种形态）。
 */
export function readSchemaMetadata(db: StoreDatabase, key: string): string | undefined {
  if (!hasSchemaMetadataTable(db)) {
    return undefined;
  }
  const row = db.prepare("SELECT metadata_value FROM amazon_schema_metadata WHERE metadata_key = ?").get(key);
  return typeof row?.metadata_value === "string" ? row.metadata_value : undefined;
}

export function writeSchemaMetadata(db: StoreDatabase, key: string, value: string): boolean {
  if (!hasSchemaMetadataTable(db)) {
    return false;
  }
  db.prepare(metadataUpsertSql).run(key, value, new Date().toISOString());
  return true;
}

export interface StoreTableStats {
  rowCount: number;
  maxId: number | null;
}

/**
 * 表的廉价统计指纹：(COUNT(*), MAX(id))。
 *
 * COUNT(*) 走覆盖索引、MAX(id) 走主键定位，各约 0.01ms；两者必须拆成两条语句 ——
 * 合并成一条 SELECT 会让 SQLite 放弃这两个优化，退化成全表扫描
 * （本项目 175MB 库的宽表实测约 50ms），那样门禁本身就成了新瓶颈。
 */
export function readStoreTableStats(db: StoreDatabase, table: string): StoreTableStats {
  assertSqlIdentifier(table, "table");
  const countRow = db.prepare(`SELECT COUNT(*) AS row_count FROM ${table}`).get() as
    | { row_count: number | bigint }
    | undefined;
  return {
    rowCount: Number(countRow?.row_count ?? 0),
    maxId: readStoreTableMaxId(db, table)
  };
}

/** 主键高位，O(log n)；只看「有没有新行追加」时用它，省掉可能的全表 COUNT(*)。 */
export function readStoreTableMaxId(db: StoreDatabase, table: string): number | null {
  assertSqlIdentifier(table, "table");
  const maxRow = db.prepare(`SELECT MAX(id) AS max_id FROM ${table}`).get() as
    | { max_id: number | bigint | null }
    | undefined;
  const maxId = maxRow?.max_id;
  return maxId === null || maxId === undefined ? null : Number(maxId);
}

/**
 * 多张表的组合指纹，用于判断「源数据自上次维护后有没有变化」。
 *
 * maxIdOnly：只采样 MAX(id)（新行追加、行被截断都能看出来），不给宽表付 COUNT(*)
 * 的扫描成本（普通行表 COUNT(*) 有覆盖索引优化，宽表未必有）。
 */
export function storeTablesFingerprint(
  db: StoreDatabase,
  tables: readonly string[],
  options: { maxIdOnly?: boolean } = {}
): string {
  return tables
    .map((table) => {
      if (options.maxIdOnly) {
        return `${table}=${readStoreTableMaxId(db, table) ?? "-"}`;
      }
      const stats = readStoreTableStats(db, table);
      return `${table}=${stats.rowCount}/${stats.maxId ?? "-"}`;
    })
    .join(";");
}

function parseDerivedMaintenanceState(value: string | undefined): { input: string; output: number } | null {
  if (!value) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    const record = parsed as Record<string, unknown>;
    if (typeof record.input !== "string" || typeof record.output !== "number" || !Number.isFinite(record.output)) {
      return null;
    }
    return { input: record.input, output: record.output };
  } catch {
    return null;
  }
}

/**
 * 派生数据维护门禁：源表指纹没变、派生表行数也没减少时整段跳过。
 *
 * 设计目标是保留「每次 initSchema 都能从源表重建派生数据」的自愈语义，
 * 同时去掉数据没变时每次启动都要付的全表重算：
 * - 源表新增或被替换 → (COUNT(*), MAX(id)) 变化 → 重算；
 * - 派生表被删行 → 行数低于上次记录 → 重算；
 * - 派生表只是被采集追加上新行 → 已有行仍在，跳过即可。
 *
 * 纯删除型维护（例如按质量规则清理）不传 outputRowCount：它不需要「补回被删的行」，
 * 只看输入有没有变化就够。
 *
 * 记录的指纹在 work 执行之后重新采样，这样 work 自己写进去的派生数据
 * 不会在下次启动时被误判成「输入变了」。
 */
export function runDerivedStoreMaintenance(
  db: StoreDatabase,
  key: string,
  inputFingerprint: () => string,
  work: () => void,
  outputRowCount?: () => number
): boolean {
  const stored = parseDerivedMaintenanceState(readSchemaMetadata(db, key));
  const input = inputFingerprint();
  if (stored && stored.input === input && (!outputRowCount || outputRowCount() >= stored.output)) {
    return false;
  }
  work();
  writeSchemaMetadata(db, key, JSON.stringify({ input, output: outputRowCount?.() ?? 0 }));
  return true;
}

export function backfillProductPriceHistoryPromos(db: StoreDatabase): void {
  db.exec(`
    UPDATE amazon_product_price_history
    SET coupon_text = COALESCE(
      NULLIF(TRIM(coupon_text), ''),
      (
        SELECT s.coupon_text FROM amazon_bestseller_rank_snapshot s
        WHERE s.snapshot_date = amazon_product_price_history.snapshot_date
          AND s.category_id = amazon_product_price_history.category_id
          AND s.asin = amazon_product_price_history.asin
          AND s.marketplace = amazon_product_price_history.marketplace
          AND s.coupon_text IS NOT NULL
          AND TRIM(s.coupon_text) <> ''
          AND LENGTH(s.coupon_text) <= 90
          AND (LOWER(s.coupon_text) LIKE '%coupon%' OR LOWER(s.coupon_text) LIKE '%save%')
        ORDER BY s.rank_no ASC
        LIMIT 1
      ),
      (
        SELECT ks.coupon_text FROM amazon_keyword_serp_snapshot ks
        WHERE ks.snapshot_date = amazon_product_price_history.snapshot_date
          AND ks.asin = amazon_product_price_history.asin
          AND ks.marketplace = amazon_product_price_history.marketplace
          AND ks.coupon_text IS NOT NULL
          AND TRIM(ks.coupon_text) <> ''
          AND LENGTH(ks.coupon_text) <= 90
          AND (LOWER(ks.coupon_text) LIKE '%coupon%' OR LOWER(ks.coupon_text) LIKE '%save%')
        ORDER BY ks.absolute_rank ASC
        LIMIT 1
      )
    )
    WHERE coupon_text IS NULL OR TRIM(coupon_text) = '';

    UPDATE amazon_product_price_history
    SET deal_badge = COALESCE(
      NULLIF(TRIM(deal_badge), ''),
      (
        SELECT s.deal_badge FROM amazon_bestseller_rank_snapshot s
        WHERE s.snapshot_date = amazon_product_price_history.snapshot_date
          AND s.category_id = amazon_product_price_history.category_id
          AND s.asin = amazon_product_price_history.asin
          AND s.marketplace = amazon_product_price_history.marketplace
          AND s.deal_badge IS NOT NULL
          AND TRIM(s.deal_badge) <> ''
          AND LENGTH(s.deal_badge) <= 90
          AND (
            LOWER(s.deal_badge) LIKE '%limited time deal%'
            OR LOWER(s.deal_badge) LIKE '%prime exclusive deal%'
            OR LOWER(s.deal_badge) LIKE '%prime exclusive savings%'
            OR LOWER(s.deal_badge) LIKE '%prime day deal%'
            OR LOWER(s.deal_badge) LIKE '%primeday deal%'
            OR LOWER(s.deal_badge) LIKE '%prime-day deal%'
            OR LOWER(s.deal_badge) LIKE '%prime big deal day%'
            OR LOWER(s.deal_badge) LIKE '%prime early access deal%'
            OR LOWER(s.deal_badge) LIKE '%prime member exclusive deal%'
            OR LOWER(s.deal_badge) LIKE '%deal of the day%'
            OR LOWER(s.deal_badge) LIKE '%lightning deal%'
            OR LOWER(s.deal_badge) LIKE '%black friday deal%'
            OR LOWER(s.deal_badge) LIKE '%cyber monday deal%'
            OR LOWER(TRIM(s.deal_badge)) = 'deal'
          )
        ORDER BY s.rank_no ASC
        LIMIT 1
      ),
      (
        SELECT ks.deal_badge FROM amazon_keyword_serp_snapshot ks
        WHERE ks.snapshot_date = amazon_product_price_history.snapshot_date
          AND ks.asin = amazon_product_price_history.asin
          AND ks.marketplace = amazon_product_price_history.marketplace
          AND ks.deal_badge IS NOT NULL
          AND TRIM(ks.deal_badge) <> ''
          AND LENGTH(ks.deal_badge) <= 90
          AND (
            LOWER(ks.deal_badge) LIKE '%limited time deal%'
            OR LOWER(ks.deal_badge) LIKE '%prime exclusive deal%'
            OR LOWER(ks.deal_badge) LIKE '%prime exclusive savings%'
            OR LOWER(ks.deal_badge) LIKE '%prime day deal%'
            OR LOWER(ks.deal_badge) LIKE '%primeday deal%'
            OR LOWER(ks.deal_badge) LIKE '%prime-day deal%'
            OR LOWER(ks.deal_badge) LIKE '%prime big deal day%'
            OR LOWER(ks.deal_badge) LIKE '%prime early access deal%'
            OR LOWER(ks.deal_badge) LIKE '%prime member exclusive deal%'
            OR LOWER(ks.deal_badge) LIKE '%deal of the day%'
            OR LOWER(ks.deal_badge) LIKE '%lightning deal%'
            OR LOWER(ks.deal_badge) LIKE '%black friday deal%'
            OR LOWER(ks.deal_badge) LIKE '%cyber monday deal%'
            OR LOWER(TRIM(ks.deal_badge)) = 'deal'
          )
        ORDER BY ks.absolute_rank ASC
        LIMIT 1
      )
    )
    WHERE deal_badge IS NULL OR TRIM(deal_badge) = '';
  `);
}
