import type { StoreDatabase, StoreValue } from "./store-database.js";
import { buildCompetitorActionInsights } from "@amazon-monitor/shared";
import type { BsrSourceType, CompetitorActionInsight, CompetitorActivityEvent } from "@amazon-monitor/shared";
import { buildBsrRankChanges } from "./bsr-rank-changes.js";
import { hasEarlierBsrHistory, previousUsableBsrDate } from "./bsr-history-queries.js";
import { listUsableBsrRankHistoryRows } from "./bsr-history-migrations.js";
import { runDerivedStoreMaintenance, storeTablesFingerprint } from "./migration-utils.js";
import { mapActivityEvent, type ActivityEventRow } from "./snapshot-mappers.js";
import { shouldExposeActivityEvent } from "./review-guards.js";
import { insertRowsInBatches, withTransaction } from "./sql-utils.js";

const actionInsightConflictTarget = `
      insight_date,
      source_type,
      (COALESCE(source_id, -1)),
      category,
      (COALESCE(asin, 'brand:' || COALESCE(brand, ''))),
      insight_type`;

const actionInsightTargetIndex = "idx_action_insight_unique_target";

/** 唯一目标索引一旦建好，表里就不可能再存在重复目标行，全表去重可以整段跳过。 */
export function dedupeActionInsightTargets(db: StoreDatabase): void {
  if (actionInsightTargetIndexExists(db)) {
    return;
  }
  // `NOT EXISTS` 而不是 `id NOT IN (SELECT MIN(id) ...)`：子查询列可空时 NOT IN
  // 会因三值逻辑静默变成「一行都不删」，且两个引擎都无法规划成 anti-join。
  db.prepare(
    `DELETE FROM amazon_competitor_action_insight
     WHERE NOT EXISTS (
       SELECT 1 FROM (
         SELECT MIN(id) AS keep_id
         FROM amazon_competitor_action_insight
         GROUP BY ${actionInsightConflictTarget}
       ) keep WHERE keep.keep_id = amazon_competitor_action_insight.id
     )`
  ).run();
}

export function ensureActionInsightTargetIndex(db: StoreDatabase): void {
  // IF NOT EXISTS 仍然要解析并尝试执行一次 DDL，先查 sqlite_master（约 0.01ms）避免无谓的写事务。
  if (actionInsightTargetIndexExists(db)) {
    return;
  }
  db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS ${actionInsightTargetIndex}
     ON amazon_competitor_action_insight (${actionInsightConflictTarget})`
  );
}

function actionInsightTargetIndexExists(db: StoreDatabase): boolean {
  // `sqlite_master` 只存在于 SQLite；PostgreSQL 走 pg_indexes。两条路径都是单次
  // 索引元数据读取，不会产生写事务。
  if (db.dialect === "postgres") {
    return (
      db
        .prepare("SELECT 1 AS present FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ?")
        .get(actionInsightTargetIndex) !== undefined
    );
  }
  return (
    db
      .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'index' AND name = ?")
      .get(actionInsightTargetIndex) !== undefined
  );
}

/**
 * 清理落在非 ok 质量 scope 上的类目洞察。
 *
 * 纯删除型维护：不需要「补回被删的行」，所以只看输入有没有变化 ——
 * 质量表统计 + 洞察表主键高位（新洞察是追加写入，MAX(id) 会变；宽表故意不付 COUNT(*)）。
 */
export function pruneLowQualityCategoryActionInsights(db: StoreDatabase): void {
  runDerivedStoreMaintenance(
    db,
    "derived_action_insight_quality_prune_v1",
    () => storeTablesFingerprint(db, ["amazon_bsr_snapshot_quality", "amazon_competitor_action_insight"], { maxIdOnly: true }),
    () => deleteLowQualityCategoryActionInsights(db)
  );
}

function deleteLowQualityCategoryActionInsights(db: StoreDatabase): void {
  db.prepare(
    `DELETE FROM amazon_competitor_action_insight
     WHERE source_type = 'category_bestseller'
      AND EXISTS (
        SELECT 1
        FROM amazon_bsr_snapshot_quality q
        WHERE q.snapshot_date = amazon_competitor_action_insight.insight_date
          AND q.source_type = amazon_competitor_action_insight.source_type
          AND q.source_id = amazon_competitor_action_insight.source_id
          AND q.category = amazon_competitor_action_insight.category
          AND q.quality_status <> 'ok'
      )`
  ).run();
}

export function backfillCompetitorActionInsights(db: StoreDatabase): void {
  // COUNT(*) 在宽表上要全表扫描（约 2ms），EXISTS + LIMIT 1 直接走索引定位。
  const existing = db.prepare("SELECT 1 AS present FROM amazon_competitor_action_insight LIMIT 1").get();
  if (existing !== undefined) {
    return;
  }

  const scopes = db
    .prepare(
      `SELECT DISTINCT snapshot_date, source_type, source_id
       FROM amazon_bsr_rank_history
       ORDER BY snapshot_date, source_type, source_id`
    )
    .all() as Array<{ snapshot_date: string; source_type: BsrSourceType; source_id: number | null }>;

  for (const scope of scopes) {
    upsertCompetitorActionInsights(db, buildCompetitorActionInsightsForScope(db, scope));
  }
}

export function refreshCategoryActionInsightsForQualityRules(db: StoreDatabase): void {
  const scopes = db
    .prepare(
      `SELECT DISTINCT snapshot_date, source_type, source_id
       FROM amazon_bsr_rank_history
       WHERE source_type = 'category_bestseller'
       ORDER BY snapshot_date, source_id`
    )
    .all() as Array<{ snapshot_date: string; source_type: BsrSourceType; source_id: number | null }>;

  for (const scope of scopes) {
    replaceCompetitorActionInsightsForScope(db, {
      sourceType: scope.source_type,
      sourceId: scope.source_id,
      date: scope.snapshot_date,
      items: buildCompetitorActionInsightsForScope(db, scope)
    });
  }
}

export function refreshActionInsightsForTraceability(db: StoreDatabase): void {
  const scopes = db
    .prepare(
      `SELECT DISTINCT snapshot_date, source_type, source_id
       FROM amazon_bsr_rank_history
       ORDER BY snapshot_date, source_type, source_id`
    )
    .all() as Array<{ snapshot_date: string; source_type: BsrSourceType; source_id: number | null }>;

  for (const scope of scopes) {
    replaceCompetitorActionInsightsForScope(db, {
      sourceType: scope.source_type,
      sourceId: scope.source_id,
      date: scope.snapshot_date,
      items: buildCompetitorActionInsightsForScope(db, scope)
    });
  }
}

export function buildCompetitorActionInsightsForScope(
  db: StoreDatabase,
  scope: { snapshot_date: string; source_type: BsrSourceType; source_id: number | null }
): CompetitorActionInsight[] {
  if (!canWriteActionInsightsForScope(db, scope.source_type, scope.source_id, scope.snapshot_date)) {
    return [];
  }
  const sourceId = scope.source_id ?? undefined;
  const today = listUsableBsrRankHistoryRows(db, {
    date: scope.snapshot_date,
    sourceType: scope.source_type,
    sourceId
  });
  if (!today.length) {
    return [];
  }
  const previousDate = previousUsableBsrDate(db, {
    beforeDate: scope.snapshot_date,
    sourceType: scope.source_type,
    sourceId
  });
  if (
    !previousDate &&
    hasEarlierBsrHistory(db, {
      beforeDate: scope.snapshot_date,
      sourceType: scope.source_type,
      sourceId
    })
  ) {
    return [];
  }
  const yesterday = previousDate
    ? listUsableBsrRankHistoryRows(db, {
        date: previousDate,
        sourceType: scope.source_type,
        sourceId
      })
    : [];
  const activityEvents =
    scope.source_type === "category_bestseller" && scope.source_id !== null
      ? listActivityEventRows(db, { date: scope.snapshot_date, categoryId: scope.source_id })
      : [];
  return buildCompetitorActionInsights({
    date: scope.snapshot_date,
    bsrChanges: buildBsrRankChanges(scope.snapshot_date, previousDate, today, yesterday),
    activityEvents
  });
}

export function replaceCompetitorActionInsightsForScope(
  db: StoreDatabase,
  input: { sourceType: BsrSourceType; sourceId: number | null; date: string; items: CompetitorActionInsight[] }
): void {
  withTransaction(db, () => {
    if (input.sourceId === null) {
      db.prepare("DELETE FROM amazon_competitor_action_insight WHERE source_type = ? AND source_id IS NULL AND insight_date = ?").run(
        input.sourceType,
        input.date
      );
    } else {
      db.prepare("DELETE FROM amazon_competitor_action_insight WHERE source_type = ? AND source_id = ? AND insight_date = ?").run(
        input.sourceType,
        input.sourceId,
        input.date
      );
    }
    if (input.items.length === 0 || !canWriteActionInsightsForScope(db, input.sourceType, input.sourceId, input.date)) {
      return;
    }
    insertCompetitorActionInsightRows(db, input.items);
  });
}

export function canWriteActionInsightsForScope(db: StoreDatabase, sourceType: BsrSourceType, sourceId: number | null, date: string): boolean {
  if (sourceType !== "category_bestseller") {
    return true;
  }
  const sourceClause = sourceId === null ? "source_id IS NULL" : "source_id = ?";
  const params: StoreValue[] = sourceId === null ? [date, sourceType] : [date, sourceType, sourceId];
  const row = db
    .prepare(
      `SELECT
        SUM(CASE WHEN quality_status = 'ok' THEN 1 ELSE 0 END) AS ok_count,
        SUM(CASE WHEN quality_status <> 'ok' THEN 1 ELSE 0 END) AS bad_count
       FROM amazon_bsr_snapshot_quality
       WHERE snapshot_date = ? AND source_type = ? AND ${sourceClause}`
    )
    .get(...params) as { ok_count: number | null; bad_count: number | null } | undefined;
  return (row?.ok_count ?? 0) > 0 && (row?.bad_count ?? 0) === 0;
}

export function upsertCompetitorActionInsights(db: StoreDatabase, items: CompetitorActionInsight[]): void {
  if (!items.length) {
    return;
  }
  withTransaction(db, () => insertCompetitorActionInsightRows(db, items));
}

function insertCompetitorActionInsightRows(db: StoreDatabase, items: CompetitorActionInsight[]): void {
  const insertSql = `INSERT INTO amazon_competitor_action_insight
     (insight_date, previous_date, source_type, source_id, source_name, marketplace, category, asin, brand, title,
      insight_type, confidence, current_rank, previous_rank, rank_change, price, product_url, evidence, inferred_action, suggested_response)`;
  const bindRow = (item: CompetitorActionInsight): StoreValue[] => [
    item.insightDate,
    item.previousDate ?? null,
    item.sourceType,
    item.sourceId,
    item.sourceName,
    item.marketplace,
    item.category,
    item.asin,
    item.brand,
    item.title,
    item.insightType,
    item.confidence,
    item.currentRank,
    item.previousRank,
    item.rankChange,
    item.price,
    item.productUrl,
    item.evidence,
    item.inferredAction,
    item.suggestedResponse
  ];
  const conflictSql = `ON CONFLICT (${actionInsightConflictTarget}) DO UPDATE SET
        previous_date = excluded.previous_date,
        source_name = excluded.source_name,
        marketplace = excluded.marketplace,
        brand = excluded.brand,
        title = excluded.title,
        confidence = excluded.confidence,
        current_rank = excluded.current_rank,
        previous_rank = excluded.previous_rank,
        rank_change = excluded.rank_change,
        price = excluded.price,
        product_url = excluded.product_url,
        evidence = excluded.evidence,
        inferred_action = excluded.inferred_action,
        suggested_response = excluded.suggested_response`;

  if (db.dialect !== "postgres") {
    const stmt = db.prepare(`${insertSql}
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ${conflictSql}`);
    for (const item of items) {
      stmt.run(...bindRow(item));
    }
    return;
  }

  // If a legacy ASIN can rename a brand key, process one row per conflict scope in each batch.
  const hasBrandAsin = items.some((item) => item.asin?.startsWith("brand:"));
  insertRowsInBatches(db, insertSql, items, bindRow, {
    sql: conflictSql,
    key: (item) => JSON.stringify([
      item.insightDate, item.sourceType, item.sourceId ?? -1, item.category, item.insightType,
      hasBrandAsin ? null : item.asin ?? `brand:${item.brand ?? ""}`
    ])
  });
}

export function listActivityEventRows(db: StoreDatabase, filter: { date: string; categoryId: number }): CompetitorActivityEvent[] {
  return (
    db
      .prepare(
        `SELECT * FROM amazon_competitor_activity_event
         WHERE event_date = ? AND category_id = ?
         ORDER BY event_date DESC, id DESC`
      )
      .all(filter.date, filter.categoryId) as unknown as ActivityEventRow[]
  ).map(mapActivityEvent).filter(shouldExposeActivityEvent);
}
