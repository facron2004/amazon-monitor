import type { StoreDatabase } from "./store-database.js";
import {
  mapAlert,
  mapChange,
  mapTaskLog,
  type AlertRow,
  type ChangeRow,
  type TaskLogRow
} from "./operational-mappers.js";
import {
  normalizeCollectErrorForGrouping,
  type AlertLog,
  type CollectFailureSummary,
  type CollectTaskLog
} from "@amazon-monitor/shared";
import { classifyCollectionError } from "../amazon/retry.js";
import { isoDateOffset } from "./date-utils.js";
import { ensureColumn } from "./migration-utils.js";
import { buildWhere, clampLimit, clampOffset, insertRowsInBatches, nowIso, whereEq, withTransaction } from "./sql-utils.js";
import type { Store } from "./types.js";

export interface TaskLogTelemetryFields {
  errorCategory?: string | null;
  httpStatus?: number | null;
  detailBreakerTripped?: boolean | null;
  zipVerified?: boolean | null;
}

export type CollectTaskLogWithTelemetry = CollectTaskLog & TaskLogTelemetryFields;
export type InsertTaskLogInput = Parameters<Store["insertTaskLog"]>[0] & TaskLogTelemetryFields;

export interface CollectFailureMarketplaceRow {
  marketplace: string;
  totalJobs: number;
  failedJobs: number;
  blockedJobs: number;
}

export interface CollectFailureSummaryExtended extends CollectFailureSummary {
  byErrorCategory: Record<string, number>;
  byMarketplace: CollectFailureMarketplaceRow[];
}

type ExtendedTaskLogRow = TaskLogRow & {
  error_category?: string | null;
  http_status?: number | null;
  detail_breaker_tripped?: number | boolean | null;
  zip_verified?: number | boolean | null;
};

function encodeOptionalBoolean(value: boolean | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  return value ? 1 : 0;
}

function decodeOptionalBoolean(value: number | boolean | null | undefined): boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value;
  return Number(value) === 1;
}

function decodeOptionalInteger(value: number | null | undefined): number | null {
  if (value === undefined || value === null) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
}

function mapTaskLogWithTelemetry(row: ExtendedTaskLogRow): CollectTaskLogWithTelemetry {
  return {
    ...mapTaskLog(row),
    errorCategory: row.error_category ?? null,
    httpStatus: decodeOptionalInteger(row.http_status),
    detailBreakerTripped: decodeOptionalBoolean(row.detail_breaker_tripped),
    zipVerified: decodeOptionalBoolean(row.zip_verified)
  };
}

/** Insert a task log entry while preserving structured telemetry columns beyond shared `Store` types. */
export function insertTaskLogWithTelemetry(store: Store, input: InsertTaskLogInput): CollectTaskLogWithTelemetry {
  return (store.insertTaskLog as (payload: InsertTaskLogInput) => CollectTaskLogWithTelemetry)(input);
}

/** Extract optional telemetry columns from a `CollectTaskLog` record. */
export function extractTaskLogTelemetry(log: CollectTaskLog): TaskLogTelemetryFields {
  const extended = log as CollectTaskLogWithTelemetry;
  return {
    errorCategory: extended.errorCategory ?? null,
    httpStatus: extended.httpStatus ?? null,
    detailBreakerTripped: extended.detailBreakerTripped ?? null,
    zipVerified: extended.zipVerified ?? null
  };
}

/** Extract failure category and marketplace breakdown when provided by the operational store. */
export function extractCollectFailureDiagnostics(summary: CollectFailureSummary): {
  byErrorCategory: Record<string, number>;
  byMarketplace: CollectFailureMarketplaceRow[];
} {
  const extended = summary as CollectFailureSummary & Partial<CollectFailureSummaryExtended>;
  return {
    byErrorCategory: extended.byErrorCategory ?? {},
    byMarketplace: extended.byMarketplace ?? []
  };
}

type OperationalStoreMethods = Pick<
  Store,
  | "deleteDailyChangesForKeywordDate"
  | "insertDailyChanges"
  | "listDailyChanges"
  | "deleteAlertsForKeywordDate"
  | "replaceAlertsForKeywordDate"
  | "insertAlerts"
  | "listAlerts"
  | "countAlerts"
  | "updateAlertStatus"
  | "insertTaskLog"
  | "listTaskLogs"
  | "pruneTaskLogs"
  | "getCollectionThroughput"
  | "getKeywordSerpCoverage"
  | "countTaskLogs"
  | "getCollectDurationTrend"
  | "getReviewCriticalPassStats"
  | "getKeywordCoverageSummary"
  | "getCollectFailureSummary"
  | "saveDailyReport"
  | "getDailyReport"
>;

type OperationalStoreReturn = Omit<
  OperationalStoreMethods,
  "insertTaskLog" | "listTaskLogs" | "getCollectFailureSummary"
> & {
  insertTaskLog(input: InsertTaskLogInput): CollectTaskLogWithTelemetry;
  listTaskLogs(limit?: number, offset?: number, orgId?: number): CollectTaskLogWithTelemetry[];
  getCollectFailureSummary(days: number, orgId?: number): CollectFailureSummaryExtended;
};

export function createOperationalStore(db: StoreDatabase): OperationalStoreReturn {
  if (db.dialect !== "postgres") {
    ensureColumn(db, "amazon_collect_task_log", "error_category", "TEXT");
    ensureColumn(db, "amazon_collect_task_log", "http_status", "INTEGER");
    ensureColumn(db, "amazon_collect_task_log", "detail_breaker_tripped", "INTEGER");
    ensureColumn(db, "amazon_collect_task_log", "zip_verified", "INTEGER");
  }
  return {
    deleteDailyChangesForKeywordDate(keyword, date, orgId) {
      const { sql: where, params } = buildWhere(
        { clause: "keyword = ? AND snapshot_date = ?", params: [keyword, date] },
        whereEq("org_id", orgId)
      );
      db.prepare(`DELETE FROM amazon_competitor_daily_change ${where}`).run(...params);
    },

    insertDailyChanges(items, orgId = 1) {
      if (items.length === 0) return;
      withTransaction(db, () => insertRowsInBatches(db,
        `INSERT INTO amazon_competitor_daily_change
         (org_id, asin, keyword, marketplace, snapshot_date, yesterday_rank, today_rank, rank_change, yesterday_price,
          today_price, price_change, price_change_rate, yesterday_sponsored, today_sponsored, change_type, title, brand)`,
        items,
        (item) => [
          orgId,
          item.asin,
          item.keyword,
          item.marketplace,
          item.snapshotDate,
          item.yesterdayRank,
          item.todayRank,
          item.rankChange,
          item.yesterdayPrice,
          item.todayPrice,
          item.priceChange,
          item.priceChangeRate,
          item.yesterdaySponsored === null ? null : item.yesterdaySponsored ? 1 : 0,
          item.todaySponsored === null ? null : item.todaySponsored ? 1 : 0,
          item.changeType,
          item.title,
          item.brand
        ]
      ));
    },

    listDailyChanges(filter = {}) {
      const { sql: where, params } = buildWhere(
        whereEq("org_id", filter.orgId),
        whereEq("snapshot_date", filter.date),
        whereEq("keyword", filter.keyword)
      );
      return (
        db.prepare(`SELECT * FROM amazon_competitor_daily_change ${where} ORDER BY created_at DESC, id DESC`).all(...params) as unknown as ChangeRow[]
      ).map(mapChange);
    },

    deleteAlertsForKeywordDate(keyword, date, orgId) {
      const { sql: where, params } = buildWhere(
        { clause: "keyword = ? AND alert_date = ?", params: [keyword, date] },
        whereEq("org_id", orgId)
      );
      db.prepare(`DELETE FROM amazon_alert_log ${where}`).run(...params);
    },

    replaceAlertsForKeywordDate(keyword, date, items, orgId) {
      withTransaction(db, () => {
        const { sql: where, params } = buildWhere(
          { clause: "keyword = ? AND alert_date = ?", params: [keyword, date] },
          whereEq("org_id", orgId ?? 1)
        );
        // A regenerated alert describes the same operational issue when its type
        // and ASIN match. Keep the user's triage instead of resetting it to pending
        // every time a same-day collection refreshes prices, ranks, or copy.
        const previous = db.prepare(
          `SELECT alert_type, asin, status FROM amazon_alert_log ${where} ORDER BY id ASC`
        ).all(...params) as unknown as Array<{
          alert_type: string;
          asin: string | null;
          status: AlertLog["status"];
        }>;
        const statusByIssue = new Map(
          previous.map((row) => [`${row.alert_type}\u0000${row.asin ?? ""}`, row.status])
        );
        db.prepare(`DELETE FROM amazon_alert_log ${where}`).run(...params);
        if (items.length === 0) return;
        insertRowsInBatches(db,
          `INSERT INTO amazon_alert_log
           (org_id, alert_date, alert_type, alert_level, keyword, asin, title, brand, alert_content, old_value, new_value, status)`,
          items,
          (item) => [
            orgId ?? 1,
            item.alertDate,
            item.alertType,
            item.alertLevel,
            item.keyword,
            item.asin,
            item.title,
            item.brand,
            item.alertContent,
            item.oldValue,
            item.newValue,
            statusByIssue.get(`${item.alertType}\u0000${item.asin}`) ?? item.status
          ]
        );
      });
    },

    insertAlerts(items, orgId = 1) {
      if (items.length === 0) return;
      withTransaction(db, () => insertRowsInBatches(db,
        `INSERT INTO amazon_alert_log
         (org_id, alert_date, alert_type, alert_level, keyword, asin, title, brand, alert_content, old_value, new_value, status)`,
        items,
        (item) => [
          orgId,
          item.alertDate,
          item.alertType,
          item.alertLevel,
          item.keyword,
          item.asin,
          item.title,
          item.brand,
          item.alertContent,
          item.oldValue,
          item.newValue,
          item.status
        ]
      ));
    },

    listAlerts(filter = {}) {
      const { sql: where, params } = buildWhere(
        whereEq("org_id", filter.orgId),
        whereEq("alert_date", filter.date),
        whereEq("status", filter.status),
        whereEq("alert_level", filter.level),
        whereEq("alert_type", filter.alertType),
        whereEq("keyword", filter.keyword),
        whereEq("asin", filter.asin)
      );
      const clamped = clampLimit(filter.limit);
      const offset = clampOffset(filter.offset);
      const pagination = clamped > 0
        ? (offset > 0 ? `LIMIT ${clamped} OFFSET ${offset}` : `LIMIT ${clamped}`)
        : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
      return (db.prepare(`SELECT * FROM amazon_alert_log ${where} ORDER BY created_at DESC, id DESC ${pagination}`).all(...params) as unknown as AlertRow[]).map(
        mapAlert
      );
    },

    countAlerts(filter = {}) {
      const { sql: where, params } = buildWhere(
        whereEq("org_id", filter.orgId),
        whereEq("alert_date", filter.date),
        whereEq("status", filter.status),
        whereEq("alert_level", filter.level),
        whereEq("alert_type", filter.alertType),
        whereEq("keyword", filter.keyword),
        whereEq("asin", filter.asin)
      );
      const row = db.prepare(`SELECT COUNT(*) AS total FROM amazon_alert_log ${where}`).get(...params) as { total: number };
      return Number(row.total);
    },

    updateAlertStatus(id, status, orgId) {
      db.prepare("UPDATE amazon_alert_log SET status = ? WHERE id = ? AND (CAST(? AS TEXT) IS NULL OR org_id = ?)")
        .run(status, id, orgId ?? null, orgId ?? null);
      const row = db.prepare("SELECT * FROM amazon_alert_log WHERE id = ? AND (CAST(? AS TEXT) IS NULL OR org_id = ?)")
        .get(id, orgId ?? null, orgId ?? null) as AlertRow | undefined;
      return row ? mapAlert(row) : null;
    },

    insertTaskLog(input) {
      const row = db
        .prepare(
          `INSERT INTO amazon_collect_task_log
           (org_id, task_type, keyword_id, keyword, marketplace, status, start_time, end_time, page_count, success_count, fail_count, error_message, retry_count,
            list_ms, detail_ms, card_count, detail_count, critical_page_count, critical_review_count,
            helpful_page_count, helpful_review_count, top_star_page_count, top_star_review_count,
            error_category, http_status, detail_breaker_tripped, zip_verified)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`
        )
        .get(
          input.orgId ?? 1,
          input.taskType,
          input.keywordId,
          input.keyword,
          input.marketplace,
          input.status,
          input.startTime,
          input.endTime,
          input.pageCount,
          input.successCount,
          input.failCount,
          input.errorMessage,
          input.retryCount,
          input.listMs ?? null,
          input.detailMs ?? null,
          input.cardCount ?? null,
          input.detailCount ?? null,
          input.criticalPageCount ?? null,
          input.criticalReviewCount ?? null,
          input.helpfulPageCount ?? null,
          input.helpfulReviewCount ?? null,
          input.topStarPageCount ?? null,
          input.topStarReviewCount ?? null,
          input.errorCategory ?? null,
          input.httpStatus ?? null,
          encodeOptionalBoolean(input.detailBreakerTripped),
          encodeOptionalBoolean(input.zipVerified)
        ) as unknown as ExtendedTaskLogRow;
      return mapTaskLogWithTelemetry(row);
    },

    getKeywordSerpCoverage(days, orgId) {
      const clampedDays = Math.min(90, Math.max(1, Math.floor(days)));
      const startDate = isoDateOffset(nowIso().slice(0, 10), -(clampedDays - 1));
      const rows = db.prepare(`
        WITH snapshot_coverage AS (
          SELECT s.keyword_id AS keyword_id,
                 s.keyword AS keyword,
                 s.marketplace AS marketplace,
                 s.snapshot_date AS date,
                 COUNT(*) AS cards,
                 COUNT(DISTINCT s.page_no) AS pages
          FROM amazon_keyword_serp_snapshot s
          INNER JOIN amazon_keyword_monitor m ON m.id = s.keyword_id
          WHERE s.snapshot_date >= ? AND (CAST(? AS TEXT) IS NULL OR m.org_id = ?)
          GROUP BY s.keyword_id, s.keyword, s.marketplace, s.snapshot_date
        ),
        summary_per_day AS (
          SELECT keyword_id,
                 snapshot_date,
                 MAX(NULLIF(results_per_page, 0)) AS results_per_page
          FROM amazon_keyword_serp_summary
          WHERE snapshot_date >= ?
          GROUP BY keyword_id, snapshot_date
        )
        SELECT sc.keyword AS keyword,
               sc.marketplace AS marketplace,
               sc.date AS date,
               sc.cards AS cards,
               sc.pages AS pages,
               spd.results_per_page AS results_per_page
        FROM snapshot_coverage sc
        LEFT JOIN summary_per_day spd
          ON spd.keyword_id = sc.keyword_id AND spd.snapshot_date = sc.date
        ORDER BY sc.date DESC, sc.keyword
      `).all(startDate, orgId ?? null, orgId ?? null, startDate) as unknown as Array<{
        keyword: string;
        marketplace: string;
        date: string;
        cards: number;
        pages: number;
        results_per_page: number | null;
      }>;
      return rows.map((row) => {
        const cards = Number(row.cards ?? 0);
        const pages = Number(row.pages ?? 0);
        const rawPerPage = Number(row.results_per_page ?? 48);
        const baseline = pages * (Number.isFinite(rawPerPage) && rawPerPage > 0 ? rawPerPage : 48);
        return {
          keyword: row.keyword,
          marketplace: row.marketplace,
          date: row.date,
          cards,
          pages,
          coverageRate: baseline > 0 ? Math.min(100, Math.round((cards / baseline) * 100)) : 0
        };
      });
    },

    getCollectionThroughput(days, orgId) {
      const clampedDays = Math.min(90, Math.max(1, Math.floor(days)));
      const startTime = isoDateOffset(nowIso().slice(0, 10), -(clampedDays - 1));
      const rows = db
        .prepare(
          `SELECT substr(start_time, 1, 10) AS date,
                  task_type AS task_type,
                  COALESCE(marketplace, '') AS marketplace,
                  COUNT(*) AS jobs,
                  SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failures,
                  SUM(COALESCE(page_count, 0)) AS pages,
                  SUM(COALESCE(card_count, 0)) AS cards,
                  AVG(CASE WHEN end_time IS NOT NULL THEN ${db.dialect === "postgres"
                    ? "EXTRACT(EPOCH FROM CAST(end_time AS timestamptz) - CAST(start_time AS timestamptz))"
                    : "(julianday(end_time) - julianday(start_time)) * 86400"} END) AS avg_duration
           FROM amazon_collect_task_log
           WHERE task_type IN ('keyword_collect', 'category_collect', 'review_voc_collect', 'competitor_voc_collect')
             AND start_time >= ?
             AND (CAST(? AS TEXT) IS NULL OR org_id = ?)
           GROUP BY date, task_type, marketplace
           ORDER BY date DESC, task_type, marketplace`
        )
        .all(startTime, orgId ?? null, orgId ?? null) as unknown as Array<{
          date: string;
          task_type: string;
          marketplace: string;
          jobs: number;
          failures: number;
          pages: number;
          cards: number;
          avg_duration: number | null;
        }>;
      return rows.map((row) => ({
        date: row.date,
        taskType: row.task_type,
        marketplace: row.marketplace,
        jobs: Number(row.jobs ?? 0),
        failures: Number(row.failures ?? 0),
        pages: Number(row.pages ?? 0),
        cards: Number(row.cards ?? 0),
        avgDurationSeconds: row.avg_duration === null ? null : Math.round(Number(row.avg_duration) * 10) / 10
      }));
    },

    pruneTaskLogs(days, orgId) {
      const clampedDays = Math.min(3650, Math.max(1, Math.floor(days)));
      const cutoff = new Date(Date.now() - clampedDays * 86_400_000).toISOString();
      const result = orgId === undefined
        ? db.prepare(`DELETE FROM amazon_collect_task_log WHERE start_time < ?`).run(cutoff)
        : db.prepare(`DELETE FROM amazon_collect_task_log WHERE start_time < ? AND org_id = ?`).run(cutoff, orgId);
      return Number(result.changes ?? 0);
    },

    listTaskLogs(limit = 50, offset = 0, orgId) {
      const clamped = clampLimit(limit) || 50;
      const off = clampOffset(offset);
      const rows = orgId === undefined
        ? db.prepare("SELECT * FROM amazon_collect_task_log ORDER BY id DESC LIMIT ? OFFSET ?").all(clamped, off)
        : db.prepare("SELECT * FROM amazon_collect_task_log WHERE org_id = ? ORDER BY id DESC LIMIT ? OFFSET ?").all(orgId, clamped, off);
      return (rows as unknown as ExtendedTaskLogRow[]).map(mapTaskLogWithTelemetry);
    },

    getCollectFailureSummary(days, orgId) {
      const clampedDays = Math.min(90, Math.max(1, Math.floor(days)));
      const startDate = isoDateOffset(nowIso().slice(0, 10), -(clampedDays - 1));
      const byType = db
        .prepare(
          `SELECT task_type,
                  COUNT(*) AS total_jobs,
                  SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_jobs
           FROM amazon_collect_task_log
           WHERE start_time >= ? AND (CAST(? AS TEXT) IS NULL OR org_id = ?)
           GROUP BY task_type
           ORDER BY failed_jobs DESC, total_jobs DESC`
        )
        .all(startDate, orgId ?? null, orgId ?? null) as unknown as Array<{
          task_type: string;
          total_jobs: number;
          failed_jobs: number;
        }>;
      const byMarketplaceRows = db
        .prepare(
          `SELECT marketplace,
                  COUNT(*) AS total_jobs,
                  SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_jobs,
                  SUM(CASE WHEN status = 'failed' AND error_category IN ('blocked', 'throttled') THEN 1 ELSE 0 END) AS blocked_jobs
           FROM amazon_collect_task_log
           WHERE start_time >= ? AND (CAST(? AS TEXT) IS NULL OR org_id = ?)
           GROUP BY marketplace
           ORDER BY failed_jobs DESC, total_jobs DESC`
        )
        .all(startDate, orgId ?? null, orgId ?? null) as unknown as Array<{
          marketplace: string | null;
          total_jobs: number;
          failed_jobs: number;
          blocked_jobs: number;
        }>;
      const marketplaceMap = new Map<string, CollectFailureMarketplaceRow>();
      for (const row of byMarketplaceRows) {
        const key = row.marketplace && row.marketplace.length > 0 ? row.marketplace : "unknown";
        const existing = marketplaceMap.get(key) ?? { marketplace: key, totalJobs: 0, failedJobs: 0, blockedJobs: 0 };
        existing.totalJobs += Number(row.total_jobs ?? 0);
        existing.failedJobs += Number(row.failed_jobs ?? 0);
        existing.blockedJobs += Number(row.blocked_jobs ?? 0);
        marketplaceMap.set(key, existing);
      }

      const categoryRows = db
        .prepare(
          `SELECT error_category, COUNT(*) AS cnt
           FROM amazon_collect_task_log
           WHERE status = 'failed'
             AND error_category IS NOT NULL AND error_category <> ''
             AND start_time >= ? AND (CAST(? AS TEXT) IS NULL OR org_id = ?)
           GROUP BY error_category`
        )
        .all(startDate, orgId ?? null, orgId ?? null) as unknown as Array<{
          error_category: string;
          cnt: number;
        }>;
      const byErrorCategory: Record<string, number> = {};
      for (const row of categoryRows) {
        byErrorCategory[row.error_category] = Number(row.cnt ?? 0);
      }
      const uncategorizedFailedRows = db
        .prepare(
          `SELECT marketplace, error_message
           FROM amazon_collect_task_log
           WHERE status = 'failed'
             AND (error_category IS NULL OR error_category = '')
             AND start_time >= ? AND (CAST(? AS TEXT) IS NULL OR org_id = ?)
           ORDER BY id DESC
           LIMIT 1000`
        )
        .all(startDate, orgId ?? null, orgId ?? null) as unknown as Array<{
          marketplace: string | null;
          error_message: string | null;
        }>;
      for (const row of uncategorizedFailedRows) {
        const category = row.error_message ? classifyCollectionError(row.error_message).category : "unknown";
        byErrorCategory[category] = (byErrorCategory[category] ?? 0) + 1;
        if (category === "blocked" || category === "throttled") {
          const mpKey = row.marketplace && row.marketplace.length > 0 ? row.marketplace : "unknown";
          const entry = marketplaceMap.get(mpKey);
          if (entry) entry.blockedJobs += 1;
        }
      }

      // Group in JS after normalising: the same failure differs only by ASIN/URL/
      // timestamp per run, so exact SQL grouping would fragment every occurrence.
      const failedRows = db
        .prepare(
          `SELECT task_type, error_message
           FROM amazon_collect_task_log
           WHERE status = 'failed' AND start_time >= ? AND error_message IS NOT NULL AND error_message <> ''
             AND (CAST(? AS TEXT) IS NULL OR org_id = ?)
           ORDER BY id DESC
           LIMIT 1000`
        )
        .all(startDate, orgId ?? null, orgId ?? null) as unknown as Array<{
          task_type: string;
          error_message: string;
        }>;
      const grouped = new Map<string, { taskType: string; message: string; count: number }>();
      for (const row of failedRows) {
        const message = normalizeCollectErrorForGrouping(row.error_message);
        if (message.length === 0) continue;
        const key = `${row.task_type}|${message}`;
        const existing = grouped.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          grouped.set(key, { taskType: row.task_type, message, count: 1 });
        }
      }
      const dailyRows = db
        .prepare(
          `SELECT substr(start_time, 1, 10) AS day,
                  COUNT(*) AS total_jobs,
                  SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed_jobs
           FROM amazon_collect_task_log
           WHERE start_time >= ? AND (CAST(? AS TEXT) IS NULL OR org_id = ?)
           GROUP BY day
           ORDER BY day ASC`
        )
        .all(startDate, orgId ?? null, orgId ?? null) as unknown as Array<{
          day: string;
          total_jobs: number;
          failed_jobs: number;
        }>;
      const daily = dailyRows.map((row) => ({
        date: row.day,
        totalJobs: Number(row.total_jobs ?? 0),
        failedJobs: Number(row.failed_jobs ?? 0)
      }));
      const topErrors = [...grouped.values()]
        .sort((left, right) => right.count - left.count || left.taskType.localeCompare(right.taskType))
        .slice(0, 8);
      const byMarketplace = [...marketplaceMap.values()].sort(
        (left, right) => right.failedJobs - left.failedJobs || right.totalJobs - left.totalJobs
      );
      return {
        byType: byType.map((row) => ({
          taskType: row.task_type,
          totalJobs: Number(row.total_jobs ?? 0),
          failedJobs: Number(row.failed_jobs ?? 0)
        })),
        topErrors,
        daily,
        byErrorCategory,
        byMarketplace
      };
    },

    getKeywordCoverageSummary(days, orgId) {
      const clampedDays = Math.min(90, Math.max(1, Math.floor(days)));
      const startDate = isoDateOffset(nowIso().slice(0, 10), -(clampedDays - 1));
      const row = db
        .prepare(
          `SELECT COUNT(*) AS jobs,
                  SUM(CASE WHEN error_message LIKE '%Partial collection%' THEN 1 ELSE 0 END) AS partial_jobs
           FROM amazon_collect_task_log
           WHERE task_type = 'keyword_collect' AND status = 'success' AND start_time >= ?
             AND (CAST(? AS TEXT) IS NULL OR org_id = ?)`
        )
        .get(startDate, orgId ?? null, orgId ?? null) as { jobs: number; partial_jobs: number } | undefined;
      const keywordRows = db
        .prepare(
          `SELECT keyword, COUNT(*) AS partial_jobs
           FROM amazon_collect_task_log
           WHERE task_type = 'keyword_collect' AND status = 'success' AND start_time >= ?
             AND error_message LIKE '%Partial collection%'
             AND (CAST(? AS TEXT) IS NULL OR org_id = ?)
           GROUP BY keyword
           ORDER BY partial_jobs DESC
           LIMIT 5`
        )
        .all(startDate, orgId ?? null, orgId ?? null) as unknown as Array<{ keyword: string; partial_jobs: number }>;
      return {
        jobs: Number(row?.jobs ?? 0),
        partialJobs: Number(row?.partial_jobs ?? 0),
        topKeywords: keywordRows.map((item) => ({
          keyword: item.keyword,
          partialJobs: Number(item.partial_jobs ?? 0)
        }))
      };
    },

    getReviewCriticalPassStats(days, orgId) {
      const clampedDays = Math.min(90, Math.max(1, Math.floor(days)));
      const startDate = isoDateOffset(nowIso().slice(0, 10), -(clampedDays - 1));
      const rows = db
        .prepare(
          `SELECT marketplace,
                  COUNT(*) AS job_count,
                  SUM(CASE WHEN critical_page_count > 0 THEN 1 ELSE 0 END) AS critical_job_count,
                  SUM(COALESCE(critical_review_count, 0)) AS critical_review_count,
                  SUM(CASE WHEN helpful_page_count > 0 THEN 1 ELSE 0 END) AS helpful_job_count,
                  SUM(COALESCE(helpful_review_count, 0)) AS helpful_review_count,
                  SUM(CASE WHEN top_star_page_count > 0 THEN 1 ELSE 0 END) AS top_star_job_count,
                  SUM(COALESCE(top_star_review_count, 0)) AS top_star_review_count
           FROM amazon_collect_task_log
           WHERE task_type = 'review_voc_collect' AND start_time >= ?
             AND (CAST(? AS TEXT) IS NULL OR org_id = ?)
           GROUP BY marketplace
           ORDER BY job_count DESC`
        )
        .all(startDate, orgId ?? null, orgId ?? null) as unknown as Array<{
          marketplace: string | null;
          job_count: number;
          critical_job_count: number;
          critical_review_count: number;
          helpful_job_count: number;
          helpful_review_count: number;
          top_star_job_count: number;
          top_star_review_count: number;
        }>;
      return rows.map((row) => ({
        marketplace: row.marketplace,
        jobCount: Number(row.job_count ?? 0),
        criticalJobCount: Number(row.critical_job_count ?? 0),
        criticalReviewCount: Number(row.critical_review_count ?? 0),
        helpfulJobCount: Number(row.helpful_job_count ?? 0),
        helpfulReviewCount: Number(row.helpful_review_count ?? 0),
        topStarJobCount: Number(row.top_star_job_count ?? 0),
        topStarReviewCount: Number(row.top_star_review_count ?? 0)
      }));
    },

    getCollectDurationTrend(days, orgId) {
      const clampedDays = Math.min(90, Math.max(1, Math.floor(days)));
      const startDate = isoDateOffset(nowIso().slice(0, 10), -(clampedDays - 1));
      const rows = db
        .prepare(
          `SELECT substr(start_time, 1, 10) AS day,
                  COUNT(*) AS job_count,
                  AVG(list_ms) AS avg_list_ms,
                  AVG(detail_ms) AS avg_detail_ms
           FROM amazon_collect_task_log
           WHERE list_ms IS NOT NULL
             AND start_time >= ?
             AND (CAST(? AS TEXT) IS NULL OR org_id = ?)
           GROUP BY day
           ORDER BY day`
        )
        .all(startDate, orgId ?? null, orgId ?? null) as unknown as Array<{
          day: string;
          job_count: number;
          avg_list_ms: number | null;
          avg_detail_ms: number | null;
        }>;
      return rows.map((row) => ({
        date: row.day,
        jobCount: row.job_count,
        avgListMs: row.avg_list_ms === null ? null : Math.round(row.avg_list_ms),
        avgDetailMs: row.avg_detail_ms === null ? null : Math.round(row.avg_detail_ms)
      }));
    },

    countTaskLogs(orgId) {
      const row = orgId === undefined
        ? db.prepare("SELECT COUNT(*) AS total FROM amazon_collect_task_log").get()
        : db.prepare("SELECT COUNT(*) AS total FROM amazon_collect_task_log WHERE org_id = ?").get(orgId);
      return (row as { total: number } | undefined)?.total ?? 0;
    },

    saveDailyReport(date, keyword, markdown, orgId = 1) {
      db.prepare(
        `INSERT INTO amazon_daily_report (org_id, report_date, keyword, markdown, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(org_id, report_date, keyword) DO UPDATE SET markdown = excluded.markdown, updated_at = excluded.updated_at`
      ).run(orgId, date, keyword, markdown, nowIso());
    },

    getDailyReport(date, keyword, orgId) {
      if (keyword) {
        const row = db
          .prepare("SELECT markdown FROM amazon_daily_report WHERE report_date = ? AND keyword = ? AND (CAST(? AS TEXT) IS NULL OR org_id = ?)")
          .get(date, keyword, orgId ?? null, orgId ?? null) as { markdown: string } | undefined;
        return row?.markdown ?? "";
      }
      const rows = db.prepare(
        "SELECT markdown FROM amazon_daily_report WHERE report_date = ? AND (CAST(? AS TEXT) IS NULL OR org_id = ?) ORDER BY keyword"
      ).all(date, orgId ?? null, orgId ?? null) as {
        markdown: string;
      }[];
      return rows.map((row) => row.markdown).join("\n\n---\n\n");
    }
  };
}
