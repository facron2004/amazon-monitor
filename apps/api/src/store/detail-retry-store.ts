import type { StoreDatabase } from "./store-database.js";
import type { DetailRetryState } from "@amazon-monitor/shared";
import { buildWhere, clampLimit, clampOffset, nowIso, whereEq, whereGte } from "./sql-utils.js";
import type { Store } from "./types.js";

interface DetailRetryRow {
  org_id: number;
  marketplace: string;
  asin: string;
  consecutive_failures: number;
  last_failed_at: string | null;
  next_retry_at: string | null;
  last_error: string | null;
  recovered_count: number;
  last_recovered_at: string | null;
  updated_at: string;
}

type DetailRetryStoreMethods = Pick<
  Store,
  "getDetailRetryState" | "recordDetailFailure" | "clearDetailRetryState" | "listDetailRetryStates" | "markDetailRetryRecovered"
>;

function mapState(row: DetailRetryRow): DetailRetryState {
  return {
    orgId: row.org_id,
    marketplace: row.marketplace,
    asin: row.asin,
    consecutiveFailures: row.consecutive_failures,
    lastFailedAt: row.last_failed_at,
    nextRetryAt: row.next_retry_at,
    lastError: row.last_error,
    recoveredCount: row.recovered_count ?? 0,
    lastRecoveredAt: row.last_recovered_at ?? null,
    updatedAt: row.updated_at
  };
}

export function createDetailRetryStore(db: StoreDatabase): DetailRetryStoreMethods {
  return {
    getDetailRetryState(orgId, marketplace, asin) {
      const row = db
        .prepare(
          `SELECT * FROM amazon_detail_retry_state
           WHERE org_id = ? AND marketplace = ? AND asin = ?`
        )
        .get(orgId, marketplace, asin) as DetailRetryRow | undefined;
      return row ? mapState(row) : null;
    },

    recordDetailFailure(input) {
      const orgId = input.orgId ?? 1;
      const now = nowIso();
      const nextRetryAt = input.nextRetryAt ?? null;
      const threshold = input.cooldownFailureThreshold ?? 1;
      const row = db.prepare(
        `INSERT INTO amazon_detail_retry_state
         (org_id, marketplace, asin, consecutive_failures, last_failed_at, next_retry_at, last_error, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?, ?)
         ON CONFLICT(org_id, marketplace, asin) DO UPDATE SET
          consecutive_failures = amazon_detail_retry_state.consecutive_failures + 1,
          last_failed_at = excluded.last_failed_at,
          next_retry_at = COALESCE(
            CASE WHEN amazon_detail_retry_state.consecutive_failures + 1 >= ? THEN CAST(? AS text) END,
            amazon_detail_retry_state.next_retry_at
          ),
          last_error = excluded.last_error,
          updated_at = excluded.updated_at
         RETURNING *`
      ).get(
        orgId, input.marketplace, input.asin, now, threshold <= 1 ? nextRetryAt : null,
        input.error ?? null, now, threshold, nextRetryAt
      ) as unknown as DetailRetryRow;
      return mapState(row);
    },

    clearDetailRetryState(orgId, marketplace, asin) {
      db.prepare(
        `DELETE FROM amazon_detail_retry_state WHERE org_id = ? AND marketplace = ? AND asin = ?`
      ).run(orgId, marketplace, asin);
    },

    markDetailRetryRecovered(orgId, marketplace, asin) {
      // SQLite takes the writer lock even when an UPDATE finds no row.
      if (db.dialect !== "postgres" && !db.prepare(
        "SELECT 1 FROM amazon_detail_retry_state WHERE org_id = ? AND marketplace = ? AND asin = ?"
      ).get(orgId, marketplace, asin)) {
        return false;
      }
      const result = db
        .prepare(
          `UPDATE amazon_detail_retry_state
           SET consecutive_failures = 0,
               next_retry_at = NULL,
               last_error = NULL,
               recovered_count = recovered_count + 1,
               last_recovered_at = ?,
               updated_at = ?
           WHERE org_id = ? AND marketplace = ? AND asin = ?`
        )
        .run(nowIso(), nowIso(), orgId, marketplace, asin);
      return Number(result.changes ?? 0) > 0;
    },

    listDetailRetryStates(filter = {}) {
      const { sql: where, params } = buildWhere(
        whereEq("org_id", filter.orgId),
        filter.coolingDownOnly ? whereGte("next_retry_at", nowIso()) : undefined
      );
      const limit = clampLimit(filter.limit);
      const offset = clampOffset(filter.offset);
      const pagination = limit > 0
        ? (offset > 0 ? `LIMIT ${limit} OFFSET ${offset}` : `LIMIT ${limit}`)
        : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
      const rows = db
        .prepare(
          `SELECT * FROM amazon_detail_retry_state ${where}
           ORDER BY next_retry_at DESC, updated_at DESC ${pagination}`
        )
        .all(...params) as unknown as DetailRetryRow[];
      return rows.map(mapState);
    }
  };
}
