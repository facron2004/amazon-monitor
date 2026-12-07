import type { StoreDatabase, StoreValue } from "./store-database.js";
import {
  dataSourceSyncErrorCodes,
  dataSourceSyncOperations,
  type CreateDataSourceSyncRunInput,
  type DataSourceConfig,
  type DataSourceStatus,
  type DataSourceSyncStatus,
  type DataSourceSyncOperation,
  type DataSourceSyncErrorCode,
  type DataSourceSyncRun,
  type DataSourceSyncRunStatus,
  type DataSourceType,
  type SpApiSyncDomain,
  type SpApiSyncMode,
  type SpApiSyncTrigger
} from "@amazon-monitor/shared";
import { buildWhere, clampLimit, clampOffset, insertRowsInBatches, jsonArraySql, nowIso, whereEq, withTransaction, type WhereBuilder } from "./sql-utils.js";
import type { Store } from "./types.js";

type DataSourceStoreMethods = Pick<
  Store,
  | "createDataSource"
  | "updateDataSource"
  | "getDataSource"
  | "listDataSources"
  | "createDataSourceSyncRun"
  | "createScheduledDataSourceSyncRuns"
  | "markDataSourcesPending"
  | "getDataSourceSyncRun"
  | "setDataSourceSyncRunExternalRequest"
  | "setDataSourceSyncRunCheckpoint"
  | "finishDataSourceSyncRun"
  | "listDataSourceSyncRuns"
>;

interface DataSourceRow {
  id: number;
  org_id: number;
  name: string;
  source_type: string;
  marketplace: string | null;
  status: string;
  sync_status: string;
  last_synced_at: string | null;
  last_success_at: string | null;
  sync_error: string | null;
  owner_id: number | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

interface DataSourceSyncRunRow {
  id: number;
  org_id: number;
  data_source_id: number;
  operation: string;
  domain: string | null;
  trigger: string | null;
  mode: string | null;
  idempotency_key: string | null;
  credential_version: number | null;
  marketplaces_json: string;
  requested_from_date: string | null;
  requested_to_date: string | null;
  checkpoint_summary: string | null;
  external_request_id: string | null;
  retry_count: number;
  status: string;
  total_rows: number;
  imported_rows: number;
  failed_rows: number;
  created_records: number;
  updated_records: number;
  error_code: string | null;
  error_summary: string | null;
  initiated_by_id: number | null;
  initiated_by_name: string | null;
  started_at: string;
  finished_at: string | null;
}

interface ScheduledSyncRunRow {
  org_id: number;
  data_source_id: number;
  idempotency_key: string;
  id: number | null;
}

export function createDataSourceStore(db: StoreDatabase): DataSourceStoreMethods {
  return {
    createDataSource(input) {
      const now = nowIso();
      const created = db.prepare(
        `INSERT INTO data_source_configs
         (org_id, name, source_type, marketplace, status, sync_status, last_synced_at,
          last_success_at, sync_error, owner_id, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        input.orgId,
        input.name,
        input.sourceType,
        input.marketplace ?? null,
        input.status ?? "not_connected",
        input.syncStatus ?? "manual",
        input.lastSyncedAt ?? null,
        input.lastSuccessAt ?? null,
        input.syncError ?? null,
        input.ownerId ?? null,
        input.notes ?? null,
        now,
        now
      );
      const row = db.prepare("SELECT * FROM data_source_configs WHERE id = ?").get(created.lastInsertRowid) as unknown as DataSourceRow;
      return mapDataSource(row);
    },

    updateDataSource(id, input) {
      const existing = this.getDataSource(id);
      if (!existing) return null;
      const now = nowIso();
      db.prepare(
        `UPDATE data_source_configs SET
          name = ?,
          source_type = ?,
          marketplace = ?,
          status = ?,
          sync_status = ?,
          last_synced_at = ?,
          last_success_at = ?,
          sync_error = ?,
          owner_id = ?,
          notes = ?,
          updated_at = ?
         WHERE id = ?`
      ).run(
        input.name ?? existing.name,
        input.sourceType ?? existing.sourceType,
        input.marketplace !== undefined ? input.marketplace : existing.marketplace,
        input.status ?? existing.status,
        input.syncStatus ?? existing.syncStatus,
        input.lastSyncedAt !== undefined ? input.lastSyncedAt : existing.lastSyncedAt,
        input.lastSuccessAt !== undefined ? input.lastSuccessAt : existing.lastSuccessAt,
        input.syncError !== undefined ? input.syncError : existing.syncError,
        input.ownerId !== undefined ? input.ownerId : existing.ownerId,
        input.notes !== undefined ? input.notes : existing.notes,
        now,
        id
      );
      return this.getDataSource(id);
    },

    getDataSource(id) {
      const row = db.prepare("SELECT * FROM data_source_configs WHERE id = ?").get(id) as unknown as DataSourceRow | undefined;
      return row ? mapDataSource(row) : null;
    },

    listDataSources(filter = {}) {
      const { sql, params } = buildWhere(
        whereEq("org_id", filter.orgId),
        whereEq("source_type", filter.sourceType),
        whereEq("status", filter.status),
        qWhere(filter.q)
      );
      const limit = clampLimit(filter.limit ?? 100);
      const offset = clampOffset(filter.offset);
      return db.prepare(
        `SELECT * FROM data_source_configs
         ${sql}
         ORDER BY
          CASE status
            WHEN 'attention' THEN 0
            WHEN 'not_connected' THEN 1
            WHEN 'connected' THEN 2
            ELSE 3
          END,
          updated_at DESC,
          id DESC
         LIMIT ? OFFSET ?`
      ).all(...params, limit, offset).map((row) => mapDataSource(row as unknown as DataSourceRow));
    },

    createDataSourceSyncRun(input) {
      const source = db.prepare(
        "SELECT id FROM data_source_configs WHERE id = ? AND org_id = ?"
      ).get(input.dataSourceId, input.orgId);
      if (!source) {
        throw Object.assign(new Error("Data source not found"), { statusCode: 404 });
      }
      if (input.idempotencyKey) {
        const existing = getDataSourceSyncRunByIdempotencyKey(db, input.dataSourceId, input.idempotencyKey);
        if (existing) return existing;
      }
      let result: { lastInsertRowid: number | bigint };
      try {
        result = db.prepare(`${syncRunInsertSql} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(...syncRunValues(input));
      } catch (error) {
        if (!input.idempotencyKey || !isUniqueConstraintError(error)) throw error;
        const existing = getDataSourceSyncRunByIdempotencyKey(db, input.dataSourceId, input.idempotencyKey);
        if (existing) return existing;
        throw error;
      }
      const run = getDataSourceSyncRun(db, Number(result.lastInsertRowid));
      if (!run) throw new Error("Failed to create data source sync run");
      return run;
    },

    createScheduledDataSourceSyncRuns(inputs) {
      if (inputs.length === 0) return [];
      const byKey = new Map<string, (typeof inputs)[number]>();
      for (const input of inputs) {
        const key = scheduledRunKey(input.orgId, input.dataSourceId, input.idempotencyKey);
        if (!byKey.has(key)) byKey.set(key, input);
      }
      const uniqueInputs = [...byKey.values()];
      const ids = new Map<string, number>();
      const findRuns = db.prepare(`WITH requested AS (
          SELECT CAST(value ->> 'orgId' AS BIGINT) AS org_id,
            CAST(value ->> 'dataSourceId' AS BIGINT) AS data_source_id, value ->> 'idempotencyKey' AS idempotency_key
          FROM ${jsonArraySql(db, "?", true)}
        )
        SELECT q.org_id, q.data_source_id, q.idempotency_key, r.id FROM requested q
        CROSS JOIN data_source_configs s
        LEFT JOIN data_source_sync_runs r ON r.data_source_id = q.data_source_id AND r.idempotency_key = q.idempotency_key
        WHERE s.id = q.data_source_id AND s.org_id = q.org_id`);
      const loadRunIds = (targets: typeof uniqueInputs) => {
        const requests = targets.map(({ orgId, dataSourceId, idempotencyKey }) => ({ orgId, dataSourceId, idempotencyKey }));
        const rows = findRuns.all(JSON.stringify(requests)) as unknown as ScheduledSyncRunRow[];
        if (rows.length !== targets.length) throw Object.assign(new Error("Data source not found"), { statusCode: 404 });
        for (const row of rows) {
          if (row.id !== null) ids.set(scheduledRunKey(row.org_id, row.data_source_id, row.idempotency_key), row.id);
        }
      };
      const unresolved = (targets: typeof uniqueInputs) => targets.filter(({ orgId, dataSourceId, idempotencyKey }) =>
        !ids.has(scheduledRunKey(orgId, dataSourceId, idempotencyKey)));
      loadRunIds(uniqueInputs);
      const missing = unresolved(uniqueInputs);
      if (missing.length > 0) {
        withTransaction(db, () => {
          // Concurrent schedules can request the same keys in different source orders.
          if (db.dialect === "postgres") {
            db.prepare("SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':' || ?, 0))").get("sp-api-scheduled-runs");
          }
          insertRowsInBatches(db, syncRunInsertSql, missing, syncRunValues, {
            sql: "ON CONFLICT(data_source_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING",
            key: (input) => scheduledRunKey(input.orgId, input.dataSourceId, input.idempotencyKey)
          }, (_batch, rows) => {
            for (const row of rows as unknown as Array<ScheduledSyncRunRow & { id: number }>) {
              ids.set(scheduledRunKey(row.org_id, row.data_source_id, row.idempotency_key), row.id);
            }
          });
          const skipped = unresolved(missing);
          if (skipped.length > 0) {
            loadRunIds(skipped);
            if (unresolved(skipped).length > 0) throw new Error("Failed to create scheduled sync run");
          }
        });
      }
      return inputs.map(({ orgId, dataSourceId, idempotencyKey }) => ids.get(scheduledRunKey(orgId, dataSourceId, idempotencyKey))!);
    },

    markDataSourcesPending(sourceIds) {
      if (sourceIds.length === 0) return;
      db.prepare(`UPDATE data_source_configs SET sync_status = 'pending', sync_error = NULL, updated_at = ?
        WHERE id IN (SELECT CAST(value AS BIGINT) FROM ${jsonArraySql(db, "?")})`
      ).run(nowIso(), JSON.stringify(sourceIds));
    },

    getDataSourceSyncRun(id, orgId) {
      const row = db.prepare(
        `${syncRunSelectSql} WHERE r.id = ? AND r.org_id = ?`
      ).get(id, orgId) as unknown as DataSourceSyncRunRow | undefined;
      return row ? mapSyncRun(row) : null;
    },

    setDataSourceSyncRunExternalRequest(id, orgId, externalRequestId) {
      db.prepare(`
        UPDATE data_source_sync_runs
        SET external_request_id = ?
        WHERE id = ? AND org_id = ?
      `).run(externalRequestId, id, orgId);
      return this.getDataSourceSyncRun(id, orgId);
    },

    setDataSourceSyncRunCheckpoint(id, orgId, checkpointSummary) {
      db.prepare(`
        UPDATE data_source_sync_runs
        SET checkpoint_summary = ?
        WHERE id = ? AND org_id = ? AND status IN ('pending', 'failed')
      `).run(checkpointSummary, id, orgId);
      return this.getDataSourceSyncRun(id, orgId);
    },

    finishDataSourceSyncRun(id, input) {
      db.prepare(
        `UPDATE data_source_sync_runs SET
          status = ?, total_rows = ?, imported_rows = ?, failed_rows = ?,
          created_records = ?, updated_records = ?, error_code = ?, error_summary = ?,
          checkpoint_summary = COALESCE(?, checkpoint_summary),
          external_request_id = COALESCE(?, external_request_id),
          retry_count = COALESCE(?, retry_count), finished_at = ?
         WHERE id = ?`
      ).run(
        input.status,
        input.totalRows,
        input.importedRows,
        input.failedRows,
        input.createdRecords,
        input.updatedRecords,
        input.errorCode ?? null,
        input.errorSummary ?? null,
        input.checkpointSummary ?? null,
        input.externalRequestId ?? null,
        input.retryCount ?? null,
        input.finishedAt ?? nowIso(),
        id
      );
      return getDataSourceSyncRun(db, id);
    },

    listDataSourceSyncRuns(filter) {
      const { sql, params } = buildWhere(
        whereEq("r.org_id", filter.orgId),
        whereEq("r.data_source_id", filter.dataSourceId),
        whereEq("r.status", filter.status)
      );
      const limit = clampLimit(filter.limit ?? 20, 100);
      const offset = clampOffset(filter.offset);
      return db.prepare(
        `${syncRunSelectSql}
         ${sql}
         ORDER BY r.started_at DESC, r.id DESC
         LIMIT ? OFFSET ?`
      ).all(...params, limit, offset).map((row) => mapSyncRun(row as unknown as DataSourceSyncRunRow));
    }
  };
}

const syncRunInsertSql = `INSERT INTO data_source_sync_runs
  (org_id, data_source_id, operation, domain, trigger, mode, idempotency_key, credential_version,
   marketplaces_json, requested_from_date, requested_to_date, checkpoint_summary,
   external_request_id, retry_count, status, initiated_by_id, started_at)`;

function syncRunValues(input: CreateDataSourceSyncRunInput): StoreValue[] {
  return [
    input.orgId, input.dataSourceId, input.operation, input.domain ?? null, input.trigger ?? null, input.mode ?? null,
    input.idempotencyKey ?? null, input.credentialVersion ?? null, JSON.stringify(input.marketplaces ?? []),
    input.requestedFromDate ?? null, input.requestedToDate ?? null, input.checkpointSummary ?? null,
    input.externalRequestId ?? null, input.retryCount ?? 0, "pending", input.initiatedById ?? null, input.startedAt ?? nowIso()
  ];
}

function scheduledRunKey(orgId: number, dataSourceId: number, idempotencyKey: string): string {
  return JSON.stringify([orgId, dataSourceId, idempotencyKey]);
}

const syncRunSelectSql = `SELECT r.*, COALESCE(u.display_name, u.username) AS initiated_by_name
  FROM data_source_sync_runs r
  LEFT JOIN users u ON u.id = r.initiated_by_id`;

function getDataSourceSyncRun(db: StoreDatabase, id: number): DataSourceSyncRun | null {
  const row = db.prepare(`${syncRunSelectSql} WHERE r.id = ?`).get(id) as unknown as DataSourceSyncRunRow | undefined;
  return row ? mapSyncRun(row) : null;
}

function getDataSourceSyncRunByIdempotencyKey(
  db: StoreDatabase,
  dataSourceId: number,
  idempotencyKey: string
): DataSourceSyncRun | null {
  const row = db.prepare(
    `${syncRunSelectSql} WHERE r.data_source_id = ? AND r.idempotency_key = ?`
  ).get(dataSourceId, idempotencyKey) as unknown as DataSourceSyncRunRow | undefined;
  return row ? mapSyncRun(row) : null;
}

function isUniqueConstraintError(error: unknown): boolean {
  return error instanceof Error && (
    ("code" in error && error.code === "23505") || error.message.includes("UNIQUE constraint failed")
  );
}

function mapSyncRun(row: DataSourceSyncRunRow): DataSourceSyncRun {
  return {
    id: row.id,
    orgId: row.org_id,
    dataSourceId: row.data_source_id,
    operation: mapSyncOperation(row.operation),
    domain: mapSyncDomain(row.domain),
    trigger: mapSyncTrigger(row.trigger),
    mode: mapSyncMode(row.mode),
    idempotencyKey: row.idempotency_key,
    credentialVersion: row.credential_version,
    marketplaces: parseMarketplaces(row.marketplaces_json),
    requestedFromDate: row.requested_from_date,
    requestedToDate: row.requested_to_date,
    checkpointSummary: row.checkpoint_summary,
    externalRequestId: row.external_request_id,
    retryCount: row.retry_count,
    status: mapSyncRunStatus(row.status),
    totalRows: row.total_rows,
    importedRows: row.imported_rows,
    failedRows: row.failed_rows,
    createdRecords: row.created_records,
    updatedRecords: row.updated_records,
    errorCode: mapErrorCode(row.error_code),
    errorSummary: row.error_summary,
    initiatedById: row.initiated_by_id,
    initiatedByName: row.initiated_by_name,
    startedAt: row.started_at,
    finishedAt: row.finished_at
  };
}

function mapErrorCode(value: string | null): DataSourceSyncErrorCode | null {
  return dataSourceSyncErrorCodes.includes(value as DataSourceSyncErrorCode)
    ? value as DataSourceSyncErrorCode
    : null;
}

function qWhere(q: string | undefined): WhereBuilder | null {
  const value = q?.trim().toLowerCase();
  if (!value) return null;
  return {
    clause: "(LOWER(name) LIKE ? OR LOWER(source_type) LIKE ? OR LOWER(COALESCE(marketplace, '')) LIKE ?)",
    params: [`%${value}%`, `%${value}%`, `%${value}%`]
  };
}

function mapDataSource(row: DataSourceRow): DataSourceConfig {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    sourceType: mapSourceType(row.source_type),
    marketplace: row.marketplace,
    status: mapStatus(row.status),
    syncStatus: mapSyncStatus(row.sync_status),
    lastSyncedAt: row.last_synced_at,
    lastSuccessAt: row.last_success_at,
    syncError: row.sync_error,
    ownerId: row.owner_id,
    notes: row.notes,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapSourceType(value: string): DataSourceType {
  if (
    value === "amazon_sp_api" ||
    value === "amazon_ads_api" ||
    value === "public_crawler" ||
    value === "csv_import" ||
    value === "erp_wms" ||
    value === "manual"
  ) {
    return value;
  }
  return "manual";
}

function mapStatus(value: string): DataSourceStatus {
  if (value === "not_connected" || value === "connected" || value === "attention" || value === "disabled") {
    return value;
  }
  return "not_connected";
}

function mapSyncStatus(value: string): DataSourceSyncStatus {
  if (value === "pending" || value === "success" || value === "partial" || value === "failed" || value === "manual") {
    return value;
  }
  return "manual";
}

function mapSyncOperation(value: string): DataSourceSyncOperation {
  return dataSourceSyncOperations.includes(value as DataSourceSyncOperation)
    ? value as DataSourceSyncOperation
    : "product_csv_import";
}

function mapSyncRunStatus(value: string): DataSourceSyncRunStatus {
  if (value === "pending" || value === "success" || value === "partial" || value === "failed") return value;
  return "failed";
}

function mapSyncDomain(value: string | null): SpApiSyncDomain | null {
  if (value === "sales_traffic" || value === "fba_inventory") return value;
  return null;
}

function mapSyncTrigger(value: string | null): SpApiSyncTrigger | null {
  if (value === "manual" || value === "scheduled" || value === "retry") return value;
  return null;
}

function mapSyncMode(value: string | null): SpApiSyncMode | null {
  if (value === "incremental" || value === "full" || value === "backfill") return value;
  return null;
}

function parseMarketplaces(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
      return parsed;
    }
  } catch {
    // Legacy rows without a valid marketplace list are treated as unscoped.
  }
  return [];
}

export type { DataSourceRow, DataSourceSyncRunRow };
