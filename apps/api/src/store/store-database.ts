export type StoreValue = null | number | bigint | string | Uint8Array;
export type StoreRow = Record<string, StoreValue>;

export interface StoreStatement {
  all(...values: StoreValue[]): StoreRow[];
  get(...values: StoreValue[]): StoreRow | undefined;
  /**
   * Executes a write statement.
   *
   * **`lastInsertRowid` contract** — it is only meaningful when the statement
   * actually inserted a row (`changes > 0`). A statement that wrote nothing
   * reports `lastInsertRowid = 0` on both engines:
   *
   *  - `ON CONFLICT ... DO NOTHING` that hit the conflict,
   *  - `INSERT ... SELECT` whose source produced no row.
   *
   * PostgreSQL is explicit about it (no `RETURNING` row ⇒ 0), and the SQLite
   * handle the Store runs on is normalised to match
   * (`store/sqlite-store-database.ts`) — raw `node:sqlite` would instead keep
   * the connection's previous rowid, which points at an unrelated row.
   *
   * Therefore **never** read `lastInsertRowid` to learn "the id of the row that
   * now exists" after a conflict-swallowing insert: 0 is not a valid id and the
   * existing row's id has to come from a natural-key read. The sanctioned
   * patterns are `INSERT ... ON CONFLICT DO NOTHING RETURNING *` (use the
   * returned row, e.g. `queue-store.pushJob`) or a follow-up `SELECT` keyed by
   * the natural key (e.g. `competitor-store.captureCompetitorDailyKpiSnapshot`).
   */
  run(...values: StoreValue[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}

export interface StoreDatabase {
  readonly dialect?: "postgres";
  prepare(sql: string): StoreStatement;
  exec(sql: string): void;
  close(): void;
  transaction?(work: () => void): void;
}
