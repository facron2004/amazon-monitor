import type { StoreDatabase, StoreRow, StoreStatement, StoreValue } from "./store-database.js";

export type WhereBuilder = { clause: string; param?: StoreValue; params?: StoreValue[] };

/**
 * True when this handle talks to PostgreSQL.
 *
 * PostgreSQL gets its schema from `postgres-schema.sql` (applied once at boot by
 * `openServiceStore`), so the SQLite DDL bootstrap — `CREATE TABLE ... INTEGER
 * PRIMARY KEY AUTOINCREMENT`, `PRAGMA`, virtual tables — must never run there.
 * Every SQLite-only schema initializer calls this and returns early.
 */
export function usesPostgresSchema(db: StoreDatabase): boolean {
  return db.dialect === "postgres";
}

export function withTransaction(db: StoreDatabase, work: () => void): void {
  if (db.transaction) {
    db.transaction(work);
    return;
  }
  db.exec("SAVEPOINT _sp");
  try {
    work();
    db.exec("RELEASE _sp");
  } catch (error) {
    db.exec("ROLLBACK TO _sp");
    db.exec("RELEASE _sp");
    throw error;
  }
}

/** Runs the inserts inside the caller's transaction. */
export function insertRowsInBatches<T>(
  db: StoreDatabase,
  insertSql: string,
  items: readonly T[],
  bindRow: (item: T) => StoreValue[],
  conflict?: { sql: string; key: (item: T) => string | null },
  returnRows?: (batch: readonly T[], rows: StoreRow[]) => void,
  beforeBatch?: () => void
): void {
  if (items.length === 0) return;
  // PostgreSQL also pays for a database round trip per statement.
  const batchSize = db.dialect === "postgres" ? 100 : 20;
  const statements = new Map<number, StoreStatement>();
  for (let offset = 0; offset < items.length;) {
    let end = Math.min(offset + batchSize, items.length);
    if (conflict) {
      const keys = new Set<string>();
      for (let index = offset; index < end; index++) {
        const key = conflict.key(items[index]);
        if (key === null) continue;
        // PostgreSQL cannot update the same key twice in one INSERT.
        if (keys.has(key)) {
          end = index;
          break;
        }
        keys.add(key);
      }
    }
    const batch = items.slice(offset, end);
    const rows = batch.map(bindRow);
    let statement = statements.get(batch.length);
    if (!statement) {
      const rowSql = `(${Array<string>(rows[0].length).fill("?").join(", ")})`;
      const valuesSql = Array<string>(rows.length).fill(rowSql).join(", ");
      statement = db.prepare(`${insertSql} VALUES ${valuesSql} ${conflict?.sql ?? ""}${returnRows ? " RETURNING *" : ""}`);
      statements.set(batch.length, statement);
    }
    const params = rows.flat();
    beforeBatch?.();
    if (returnRows) {
      returnRows(batch, statement.all(...params));
    } else {
      statement.run(...params);
    }
    offset = end;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function offsetStoreDate(date: string, days: number): string | null {
  const value = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(value.getTime())) return null;
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function jsonArraySql(db: StoreDatabase, expression: string, objects = false): string {
  if (db.dialect !== "postgres") return `json_each(${expression})`;
  return `${objects ? "jsonb_array_elements" : "jsonb_array_elements_text"}(CAST(${expression} AS jsonb))`;
}

export function jsonPropertySql(db: StoreDatabase, expression: string, key: string): string {
  const object = db.dialect === "postgres" ? `CAST(${expression} AS jsonb)` : expression;
  return `(${object} ->> '${key}')`;
}

export function jsonNumberSql(db: StoreDatabase, expression: string, key: string): string {
  const value = jsonPropertySql(db, expression, key);
  return db.dialect === "postgres"
    ? `(CASE ${value} WHEN 'true' THEN 1 WHEN 'false' THEN 0 ELSE CAST(NULLIF(${value}, '') AS double precision) END)`
    : `CAST(${value} AS double precision)`;
}

export function buildWhere(...conditions: Array<WhereBuilder | WhereBuilder[] | null | undefined>): { sql: string; params: StoreValue[] } {
  const flat: WhereBuilder[] = [];
  for (const cond of conditions) {
    if (!cond) continue;
    if (Array.isArray(cond)) {
      for (const item of cond) {
        if (item) flat.push(item);
      }
    } else {
      flat.push(cond);
    }
  }
  const sql = flat.length ? `WHERE ${flat.map((c) => c.clause).join(" AND ")}` : "";
  const params: StoreValue[] = [];
  for (const c of flat) {
    if (c.params !== undefined) {
      params.push(...c.params);
    }
    if (c.param !== undefined) {
      params.push(c.param);
    }
  }
  return { sql, params };
}

export function whereEq(column: string, value: unknown): WhereBuilder | null {
  if (value === undefined || value === null) return null;
  return { clause: `${column} = ?`, param: value as StoreValue };
}

export function whereIn(column: string, values: readonly string[] | undefined | null): WhereBuilder | null {
  if (!values || values.length === 0) return null;
  const placeholders = values.map(() => "?").join(", ");
  return { clause: `${column} IN (${placeholders})`, params: values.map((value) => value as StoreValue) };
}

export function whereMarketplace(column: string, value: unknown): WhereBuilder | null {
  if (value === undefined || value === null) return null;
  return {
    clause: `LOWER(REPLACE(${column}, 'www.', '')) = LOWER(REPLACE(?, 'www.', ''))`,
    param: value as StoreValue
  };
}

export function whereLte(column: string, value: unknown): WhereBuilder | null {
  if (value === undefined || value === null) return null;
  return { clause: `${column} <= ?`, param: value as StoreValue };
}

export function whereGte(column: string, value: unknown): WhereBuilder | null {
  if (value === undefined || value === null) return null;
  return { clause: `${column} >= ?`, param: value as StoreValue };
}

export function buildCalendarFilterClauses(
  asin: string,
  marketplace?: string,
  toDate?: string,
  fromDate?: string
): { sql: string; params: StoreValue[] } {
  return buildWhere(whereEq("asin", asin), whereMarketplace("marketplace", marketplace), whereLte("snapshot_date", toDate), whereGte("snapshot_date", fromDate));
}

/**
 * 分页上限归一化：缺省 / 非正数 → `0`，表示「调用方没有给出有效上限」；
 * 正数 → `min(floor(limit), max)`。
 *
 * **`clampLimit(0)` 的契约**（store 层的统一口径，调用点必须显式选一种落地方式，
 * 不让 `0` 悄悄变成 `LIMIT 0` 空页）：
 *
 *  ① 不限制 —— 查询自己拼分页子句：`limit > 0` 才加 `LIMIT`，否则全量返回。
 *     例：`insight-event-store.listInsightEvents` / `listReviewDueEvents`、
 *     `bsr-store.listBsrRankHistory` / `listBsrSnapshotQuality` / `listBsrRankChanges`。
 *     这两条 insight 查询就是被 `routes/insight-events.ts` 用 `limit: 0`
 *     显式调用「先取全量、再在内存里分页」的（契约见 `types.ts` 的
 *     `listInsightEvents` 注释），所以 0 必须保持「不限制」语义。
 *  ② 沿用调用方默认页大小 —— `clampLimit(x) || DEFAULT`。
 *     例：`queue-store.listJobs`、`report-store.*`、`notification-store.*`、
 *     `operational-store.*`、`category-price-store.*`。
 *
 * 只有在该方法自身契约保证 `limit >= 1`（路由 zod `min(1)`、内部调用方不传 0）
 * 时，才允许把 `clampLimit()` 的结果直接绑进 `LIMIT ?`；否则 0 会返回空页。
 * `clampOffset(offset)` 同理：缺省 / 负数 / 非数字 → 0。
 *
 * 非有限数字（`NaN` / `Infinity`）也归 0：直接绑进 `LIMIT ?` 会让两个引擎都报
 * 语法/类型错误，而契约上它只是「没给出有效上限」。
 */
export function clampLimit(limit: number | undefined | null, max = 1000): number {
  if (limit == null || !Number.isFinite(Number(limit)) || limit <= 0) return 0;
  return Math.min(Math.floor(Number(limit)), max);
}

export function clampOffset(offset: number | undefined | null): number {
  if (offset == null || !Number.isFinite(Number(offset)) || offset < 0) return 0;
  return Math.floor(Number(offset));
}
