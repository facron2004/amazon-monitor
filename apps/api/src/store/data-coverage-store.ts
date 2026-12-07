import type { StoreDatabase } from "./store-database.js";
import type { CollectionCoverage, DataCoverageCounts, DataCoverageGroup, DataCoverageSnapshot, QueueCoverage } from "@amazon-monitor/shared";
import type { Store } from "./types.js";
import { buildWhere, whereEq, whereGte, whereLte, whereMarketplace, clampLimit, clampOffset, withTransaction } from "./sql-utils.js";

// Only primary records are counted: derived price/BSR histories would count the same observation twice.
const recordsSql = `WITH records AS (
  SELECT m.org_id, 'keyword_snapshot' AS dataset, LOWER(REPLACE(s.marketplace, 'www.', '')) AS marketplace,
    s.asin, NULL AS categoryId, m.category_tag AS categoryName, s.keyword_id AS keywordId,
    s.data_source AS dataSource, NULL AS sourceType, s.snapshot_date AS businessDate,
    s.created_at AS importedAt, s.snapshot_date AS dedupKey, 0 AS authorizationMissing,
    CAST(s.current_price IS NOT NULL AS integer) AS hasPrice,
    CAST(s.bsr_rank IS NOT NULL AS integer) AS hasBsr,
    CAST(s.review_count IS NOT NULL AS integer) AS hasReviewCount
  FROM amazon_keyword_serp_snapshot s JOIN amazon_keyword_monitor m ON m.id = s.keyword_id
  UNION ALL
  SELECT m.org_id, 'category_snapshot', LOWER(REPLACE(s.marketplace, 'www.', '')), s.asin,
    s.category_id, s.category_name, NULL, s.data_source, NULL, s.snapshot_date, s.created_at, s.snapshot_date,
    0, CAST(s.current_price IS NOT NULL AS integer), CAST(s.bsr_rank IS NOT NULL AS integer),
    CAST(s.review_count IS NOT NULL AS integer)
  FROM amazon_bestseller_rank_snapshot s JOIN amazon_bestseller_category_monitor m ON m.id = s.category_id
  UNION ALL
  SELECT org_id, document_type, LOWER(REPLACE(marketplace, 'www.', '')), asin, NULL, NULL, NULL,
    source_reference, source_type, reviewed_at, imported_at, content_hash,
    CAST(source_type = 'authorized_import' AND NULLIF(TRIM(authorization_reference), '') IS NULL AS integer), 0, 0, 0
  FROM competitor_review_documents
), scoped AS (SELECT *, CAST(businessDate BETWEEN ? AND ? AS integer) AS inWindow FROM records `;
const countsSql = (importedAtSql: string) => `COUNT(*) AS totalRecordCount, SUM(inWindow) AS recordCount,
  SUM(inWindow) - COUNT(DISTINCT CASE WHEN inWindow = 1 THEN dedupKey END) AS duplicateCount,
  SUM(inWindow * hasPrice) AS priceRecordCount, SUM(inWindow * hasBsr) AS bsrRecordCount,
  SUM(inWindow * hasReviewCount) AS reviewCountRecordCount,
  SUM(inWindow * authorizationMissing) AS authorizationMissingCount,
  MIN(businessDate) AS firstBusinessDate, MAX(businessDate) AS lastBusinessDate,
  MAX(${importedAtSql}) AS latestImportedAt`;
const groupSql = (importedAtSql: string) => `SELECT dataset, marketplace, asin, categoryId, categoryName, keywordId, dataSource, sourceType,
  ${countsSql(importedAtSql)}, COUNT(DISTINCT CASE WHEN inWindow = 1 THEN businessDate END) AS daysWithRecords,
  MIN(CASE WHEN inWindow = 1 THEN businessDate END) AS firstWindowDate,
  MAX(CASE WHEN inWindow = 1 THEN businessDate END) AS lastWindowDate
  FROM scoped GROUP BY dataset, marketplace, asin, categoryId, categoryName, keywordId, dataSource, sourceType`;
const failureReasonSql = `CASE WHEN NULLIF(TRIM(error_message), '') IS NULL THEN NULL
  WHEN lower(error_message) LIKE '%captcha%' THEN 'captcha'
  WHEN lower(error_message) LIKE '%timeout%' OR lower(error_message) LIKE '%timed out%' THEN 'timeout'
  WHEN lower(error_message) LIKE '%browser%' THEN 'browser'
  WHEN lower(error_message) LIKE '%empty%' OR error_message LIKE '%为空%' THEN 'empty_result'
  ELSE 'other' END`;

export function createDataCoverageStore(db: StoreDatabase): Pick<Store, "getDataCoverageSnapshot"> {
  return {
    getDataCoverageSnapshot(filter) {
      const criteria = buildWhere(
        whereEq("org_id", filter.orgId), whereMarketplace("marketplace", filter.marketplace), whereEq("categoryId", filter.categoryId),
        { clause: "(sourceType IS NULL OR sourceType = ?)", param: filter.reviewSourceType ?? "authorized_import" },
        filter.asins ? filter.asins.length
          ? { clause: `asin IN (${filter.asins.map(() => "?").join(",")})`, params: filter.asins.map((asin) => asin.toUpperCase()) }
          : { clause: "0 = 1" } : null,
      );
      const importedAtSql = db.dialect === "postgres"
        ? `to_char(CAST(NULLIF(importedAt, '') AS timestamptz) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
        : "strftime('%Y-%m-%dT%H:%M:%fZ', importedAt)";
      const cte = `${recordsSql}${criteria.sql}), groups AS (${groupSql(importedAtSql)})`;
      const params = [filter.from, filter.to, ...criteria.params];
      // Run-time summaries deliberately use org/site scope, since a collector attempt can contain many ASINs.
      const runCriteria = buildWhere(whereEq("org_id", filter.orgId), whereMarketplace("marketplace", filter.marketplace),
        whereGte("substr(start_time, 1, 10)", filter.from), whereLte("substr(start_time, 1, 10)", filter.to));
      const jobCriteria = buildWhere(whereEq("q.org_id", filter.orgId),
        whereMarketplace("COALESCE(k.marketplace, c.marketplace)", filter.marketplace),
        whereGte("substr(q.created_at, 1, 10)", filter.from), whereLte("substr(q.created_at, 1, 10)", filter.to));
      let result!: DataCoverageSnapshot;
      withTransaction(db, () => {
        const groups = db.prepare(`${cte} SELECT * FROM groups
          ORDER BY dataset, marketplace, asin, categoryId, keywordId, dataSource, sourceType LIMIT ? OFFSET ?`)
          .all(...params, clampLimit(filter.limit ?? 50, 1000), clampOffset(filter.offset)) as unknown as DataCoverageGroup[];
        const totals = db.prepare(`${cte} SELECT dataset, SUM(totalRecordCount) AS totalRecordCount,
          SUM(recordCount) AS recordCount, SUM(duplicateCount) AS duplicateCount, SUM(priceRecordCount) AS priceRecordCount,
          SUM(bsrRecordCount) AS bsrRecordCount, SUM(reviewCountRecordCount) AS reviewCountRecordCount,
          SUM(authorizationMissingCount) AS authorizationMissingCount, MIN(firstBusinessDate) AS firstBusinessDate,
          MAX(lastBusinessDate) AS lastBusinessDate, MAX(latestImportedAt) AS latestImportedAt FROM groups GROUP BY dataset`)
          .all(...params) as unknown as DataCoverageCounts[];
        const { totalGroups } = db.prepare(`${cte} SELECT COUNT(*) AS totalGroups FROM groups`).get(...params) as { totalGroups: number };
        const collections = db.prepare(`SELECT task_type AS taskType, marketplace, status, COUNT(*) AS attemptCount,
          SUM(success_count) AS recordCount, SUM(fail_count) AS failedRecordCount, SUM(retry_count) AS retryCount,
          MIN(start_time) AS firstAttemptAt, MAX(start_time) AS lastAttemptAt, ${failureReasonSql} AS failureReason
          FROM amazon_collect_task_log ${runCriteria.sql} GROUP BY task_type, marketplace, status, failureReason ORDER BY task_type, status, failureReason`)
          .all(...runCriteria.params) as unknown as CollectionCoverage[];
        const jobs = db.prepare(`SELECT q.task_type AS taskType, q.status, COUNT(*) AS jobCount,
          MIN(q.date) AS firstBusinessDate, MAX(q.date) AS lastBusinessDate, MAX(q.completed_at) AS lastCompletedAt
          FROM amazon_collect_job_queue q
          LEFT JOIN amazon_keyword_monitor k ON q.task_type = 'keyword' AND k.id = q.target_id AND k.org_id = q.org_id
          LEFT JOIN amazon_bestseller_category_monitor c ON q.task_type = 'category' AND c.id = q.target_id AND c.org_id = q.org_id
          ${jobCriteria.sql} GROUP BY q.task_type, q.status ORDER BY q.task_type, q.status`)
          .all(...jobCriteria.params) as unknown as QueueCoverage[];
        result = { groups, totals, totalGroups, collections, jobs };
      });
      return result;
    },
  };
}
