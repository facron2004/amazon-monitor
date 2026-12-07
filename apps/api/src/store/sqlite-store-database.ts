import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { StoreDatabase, StoreRow, StoreValue } from "./store-database.js";

const wrappedDatabases = new WeakSet<StoreDatabase>();

/**
 * Normalises the SQLite handle the Store runs on so both engines answer
 * `run()` the same way.
 *
 * `INSERT ... ON CONFLICT DO NOTHING` is the store-layer idiom for "insert once
 * per natural key". When the conflict really happens PostgreSQL inserts nothing
 * and reports `changes = 0` / no `RETURNING` row, so `PostgresDatabase.run()`
 * already answers `lastInsertRowid = 0`.
 * node:sqlite instead keeps the *connection's* previous rowid, so the same
 * statement reports `changes = 0` but a stale `lastInsertRowid` that belongs to
 * a completely unrelated row — the exact "I got an id, so the row must exist"
 * trap that turns into a read/write of the wrong record.
 *
 * The wrapper only rewrites that one meaningless field: a statement that wrote
 * nothing reports rowid 0 on both engines. Everything else is a pass-through
 * (same connection, same statements, same DDL/transaction behaviour), so
 * `createStore()` callers and `AppStoreHandle.db` keep working on the raw
 * handle.
 */
export function sqliteStoreDatabase(db: DatabaseSync): StoreDatabase {
  const database: StoreDatabase = {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      return {
        all: (...values) => statement.all(...values) as StoreRow[],
        get: (...values) => statement.get(...values) as StoreRow | undefined,
        run: (...values) => runStatement(statement, values),
      };
    },
    exec(sql: string) {
      db.exec(sql);
    },
    close() {
      db.close();
    },
  };
  wrappedDatabases.add(database);
  return database;
}

/**
 * Wraps a SQLite handle for Store use, and returns PostgreSQL handles untouched
 * (the PG shim already reports 0 for swallowed inserts).
 */
export function toStoreDatabase(db: StoreDatabase): StoreDatabase {
  if (db.dialect === "postgres" || wrappedDatabases.has(db)) {
    return db;
  }
  return sqliteStoreDatabase(db as unknown as DatabaseSync);
}

function runStatement(
  statement: StatementSync,
  values: StoreValue[],
): { changes: number | bigint; lastInsertRowid: number | bigint } {
  const result = statement.run(...values);
  const changes = Number(result.changes);
  return {
    changes: result.changes,
    // A statement with changes = 0 wrote no row, so it has no rowid to report.
    lastInsertRowid: changes === 0 ? 0 : result.lastInsertRowid,
  };
}
