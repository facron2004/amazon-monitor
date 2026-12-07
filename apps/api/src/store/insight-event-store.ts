import { randomUUID } from "node:crypto";
import type { StoreDatabase, StoreValue, StoreStatement } from "./store-database.js";
import type {
  AsinWatchState,
  InsightEvent,
  InsightEventInput,
  InsightEventListParams,
  InsightEvidence,
  InsightEventNote,
  InsightEventSortKey,
  InsightEventTrendPoint,
  InsightScoreBreakdown,
  TopInsightFilters
} from "@amazon-monitor/shared";
import { parseJsonArray } from "./json-utils.js";
import { buildWhere, clampLimit, clampOffset, insertRowsInBatches, nowIso, whereEq, whereGte, whereLte, withTransaction, type WhereBuilder, jsonArraySql, jsonPropertySql, jsonNumberSql } from "./sql-utils.js";
import type { InsightReviewUpdate, Store } from "./types.js";

type InsightEventStoreMethods = Pick<
  Store,
  | "listInsightEvents"
  | "findSnapshotDiffEventCandidates"
  | "listTopInsights"
  | "listTopInsightFilterOptions"
  | "getInsightEvent"
  | "listInsightEventNotes"
  | "upsertInsightEvent"
  | "upsertInsightEvents"
  | "updateInsightEventStatus"
  | "updateInsightEventNote"
  | "updateInsightEventAssignee"
  | "listReviewDueEvents"
  | "summarizeInsightEventTrend"
  | "claimReviewDueEvents"
  | "releaseReviewClaim"
  | "markInsightEventReviewed"
  | "markInsightEventsReviewed"
  | "listAsinWatchStates"
  | "upsertAsinWatchState"
>;

interface InsightEventRow {
  id: string;
  org_id: number;
  event_date: string;
  asin: string | null;
  brand: string | null;
  category_id: number | null;
  keyword_id: number | null;
  event_type: InsightEvent["eventType"];
  event_level: InsightEvent["eventLevel"];
  event_title: string;
  event_summary: string;
  attribution_tags_json: string;
  evidence_json: string;
  score_total: number;
  score_level: InsightEvent["scoreLevel"];
  score_breakdown_json: string;
  suggested_action: string;
  status: InsightEvent["status"];
  assignee: string | null;
  review_due_date: string | null;
  review_result: InsightEvent["reviewResult"];
  user_note: string | null;
  created_at: string;
  updated_at: string;
}

interface AsinWatchStateRow {
  org_id: number;
  asin: string;
  watch_level: AsinWatchState["watchLevel"];
  watch_reason: string | null;
  first_watch_date: string;
  last_event_date: string | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}

interface InsightEventNoteRow {
  id: string;
  event_id: string;
  note: string;
  created_at: string;
  updated_at: string;
}

interface TopInsightFilterRow {
  marketplace: string | null;
  category_name: string | null;
  brand: string | null;
  assignee: string | null;
}

/** One `GROUP BY event_date` row of the dashboard trend aggregation. */
interface InsightEventTrendAggregateRow {
  day: string;
  total_count: number;
  open_count: number;
  p0_count: number;
  reviewed_count: number;
  validated_count: number;
}

interface ReviewDueBucketRow {
  bucket: string;
  total: number;
}

const emptyBreakdown: InsightScoreBreakdown = {
  rankingScore: 0,
  productScore: 0,
  promoScore: 0,
  brandScore: 0,
  riskScore: 0,
  reasons: []
};

const insightEventLevelOrderSql = "CASE event_level WHEN 'P0' THEN 3 WHEN 'P1' THEN 2 ELSE 1 END";
const insightEventMissingNumericSortValue = "-1000000000000";

const insightEventInsertSql = `INSERT INTO insight_events
  (id, org_id, event_date, asin, brand, category_id, keyword_id, event_type, event_level, event_title,
   event_summary, attribution_tags_json, evidence_json, score_total, score_level, score_breakdown_json,
   suggested_action, status, assignee, review_due_date, review_result, user_note, created_at, updated_at)`;

const insightEventConflictSql = `ON CONFLICT(id) DO UPDATE SET
  org_id = excluded.org_id,
  event_date = excluded.event_date,
  asin = excluded.asin,
  brand = excluded.brand,
  category_id = excluded.category_id,
  keyword_id = excluded.keyword_id,
  event_type = excluded.event_type,
  event_level = excluded.event_level,
  event_title = excluded.event_title,
  event_summary = excluded.event_summary,
  attribution_tags_json = excluded.attribution_tags_json,
  evidence_json = excluded.evidence_json,
  score_total = excluded.score_total,
  score_level = excluded.score_level,
  score_breakdown_json = excluded.score_breakdown_json,
  suggested_action = excluded.suggested_action,
  assignee = COALESCE(excluded.assignee, insight_events.assignee),
  review_due_date = COALESCE(insight_events.review_due_date, excluded.review_due_date),
  updated_at = excluded.updated_at`;

function whereJsonArrayContains(db: StoreDatabase, column: string, value: StoreValue | undefined | null): WhereBuilder | null {
  if (value === undefined || value === null || value === "") return null;
  return { clause: jsonArrayContainsClause(db, column), param: jsonArrayContainsParam(db, value) };
}

function whereStrategyTag(db: StoreDatabase, value: string | undefined | null): WhereBuilder | null {
  if (!value) return null;
  const directTagClause = jsonArrayContainsClause(db, "evidence_json", "$.strategyTags");
  const derived = derivedStrategyTagClause(db, value);
  return {
    clause: `(${directTagClause}${derived.clause ? ` OR ${derived.clause}` : ""})`,
    params: [jsonArrayContainsParam(db, value), ...derived.params]
  };
}

/**
 * The filter fragments shared by every insight-event read path, so the row
 * listings and the trend aggregation cannot drift apart.
 */
type InsightEventFilterSource = Pick<
  InsightEventListParams,
  | "orgId"
  | "status"
  | "level"
  | "eventType"
  | "reviewResult"
  | "categoryId"
  | "keywordId"
  | "brand"
  | "asin"
  | "assignee"
  | "attributionTag"
  | "strategyTag"
  | "unassignedOnly"
  | "coreOnly"
  | "newBreakoutOnly"
>;

function insightEventFilterConditions(
  db: StoreDatabase,
  params: InsightEventFilterSource
): Array<WhereBuilder | null> {
  return [
    whereEq("org_id", params.orgId),
    whereEq("status", params.status),
    whereEq("event_level", params.level),
    whereEq("event_type", params.eventType),
    whereEq("review_result", params.reviewResult),
    whereEq("category_id", params.categoryId),
    whereEq("keyword_id", params.keywordId),
    whereEq("brand", params.brand),
    whereEq("asin", params.asin),
    whereEq("assignee", params.assignee),
    whereJsonArrayContains(db, "attribution_tags_json", params.attributionTag),
    whereStrategyTag(db, params.strategyTag),
    params.unassignedOnly ? { clause: "assignee IS NULL" } : null,
    params.coreOnly ? whereCoreOnly(db) : null,
    params.newBreakoutOnly ? { clause: "event_type = 'NEW_PRODUCT_BREAKOUT'" } : null
  ];
}

function whereCoreOnly(db: StoreDatabase): WhereBuilder {
  return {
    clause: `(
      ${jsonNumberSql(db, "evidence_json", "isCoreCompetitor")} = 1
      OR EXISTS (
        SELECT 1 FROM asin_watch_states aws
        WHERE aws.org_id = insight_events.org_id
          AND aws.asin = insight_events.asin
          AND aws.watch_level = 'CORE'
      )
    )`
  };
}

function jsonArrayContainsClause(db: StoreDatabase, column: string, path?: string): string {
  // path 被嵌入 SQL 字符串字面量（无法参数化），只允许静态 JSON-path 常量，
  // 含单引号/反斜杠的值会破坏字面量边界，必须在开发期直接拒绝。
  if (path !== undefined && !/^\$[A-Za-z0-9_.]*$/.test(path)) {
    throw new Error(`Unsafe json_each path literal: ${JSON.stringify(path)}`);
  }
  if (db.dialect === "postgres") {
    // `EXISTS (SELECT 1 FROM jsonb_array_elements_text(...) WHERE value = ?)`
    // is a set-returning function per row: on 20k events the planner shows
    // `Function Scan ... loops=20000` and 360 ms for a single tag filter.
    // The containment operator answers the same question in the executor
    // (and a `jsonb_path_ops` GIN index turns it into an index seek).
    const array = path ? `(CAST(${column} AS jsonb) -> '${path.slice(2)}')` : `CAST(${column} AS jsonb)`;
    return `${array} @> CAST(? AS jsonb)`;
  }
  const array = path ? `(${column} -> '${path.slice(2)}')` : column;
  return `EXISTS (SELECT 1 FROM ${jsonArraySql(db, array)} WHERE value = ?)`;
}

/**
 * Parameter for {@link jsonArrayContainsClause}.
 *
 * PostgreSQL compares `jsonb` against a single-element JSON array; SQLite's
 * `json_each` yields the raw element, so it takes the bare scalar.
 */
function jsonArrayContainsParam(db: StoreDatabase, value: StoreValue): StoreValue {
  return db.dialect === "postgres" ? JSON.stringify([value]) : value;
}

function derivedStrategyTagClause(db: StoreDatabase, value: string): { clause: string; params: StoreValue[] } {
  /** Encode the tag literals for whichever JSON operator this dialect uses. */
  const tags = (values: string[]): StoreValue[] => values.map((item) => jsonArrayContainsParam(db, item));
  if (value === "LOW_PRICE_RANKING") {
    return {
      clause: `(${jsonArrayContainsClause(db, "attribution_tags_json")}
        AND (COALESCE(${jsonNumberSql(db, "evidence_json", "rankChange")}, 0) > 0 OR ${jsonNumberSql(db, "evidence_json", "previousRank")} IS NULL)
        AND ${jsonNumberSql(db, "evidence_json", "currentRank")} BETWEEN 1 AND 100)`,
      params: tags(["PRICE_DRIVEN"])
    };
  }
  if (value === "COUPON_DEPENDENT") {
    return { clause: jsonArrayContainsClause(db, "attribution_tags_json"), params: tags(["COUPON_DRIVEN"]) };
  }
  if (value === "DEAL_LIFT") {
    return { clause: jsonArrayContainsClause(db, "attribution_tags_json"), params: tags(["DEAL_DRIVEN"]) };
  }
  if (value === "REVIEW_ACCELERATION") {
    return { clause: jsonArrayContainsClause(db, "attribution_tags_json"), params: tags(["REVIEW_DRIVEN"]) };
  }
  if (value === "NEW_PRODUCT_MATRIX") {
    return {
      clause: `(${jsonArrayContainsClause(db, "attribution_tags_json")}
        AND (
          COALESCE(${jsonNumberSql(db, "evidence_json", "brandNewEntryCount")}, 0) >= 2
          OR COALESCE(${jsonNumberSql(db, "evidence_json", "brandRisingCount")}, 0) >= 3
          OR ${jsonArrayContainsClause(db, "attribution_tags_json")}
        ))`,
      params: tags(["NEW_PRODUCT_PUSH", "BRAND_MATRIX_PUSH"])
    };
  }
  if (value === "STABLE_HEAD") {
    return {
      clause: `(${jsonNumberSql(db, "evidence_json", "currentRank")} BETWEEN 1 AND 20
        AND ${jsonNumberSql(db, "evidence_json", "previousRank")} BETWEEN 1 AND 20
        AND ABS(COALESCE(${jsonNumberSql(db, "evidence_json", "rankChange")}, 0)) <= 5)`,
      params: []
    };
  }
  if (value === "SHORT_SURGE_REVERSION") {
    return {
      clause: `(${jsonArrayContainsClause(db, "attribution_tags_json")} OR review_result = 'REVERTED')`,
      params: tags(["PROMO_END_DROP"])
    };
  }
  if (value === "HIGH_THREAT_CORE") {
    return {
      clause: `(${jsonNumberSql(db, "evidence_json", "isCoreCompetitor")} = 1
        AND ${jsonNumberSql(db, "evidence_json", "currentRank")} BETWEEN 1 AND 50)`,
      params: []
    };
  }
  return { clause: "", params: [] };
}

export function createInsightEventStore(db: StoreDatabase): InsightEventStoreMethods {
  let upsertEventStatement: StoreStatement | undefined;
  let findSnapshotDiffCandidatesStatement: StoreStatement | undefined;
  let getEventStatement: StoreStatement | undefined;
  let getScopedEventStatement: StoreStatement | undefined;
  const reviewUpdateStatements = new Map<string, StoreStatement>();

  function markInsightEventsReviewed(reviews: ReadonlyMap<string, InsightReviewUpdate>, orgId?: number): InsightEvent[] {
    if (reviews.size === 0) return [];
    const now = nowIso();
    const updates = Array.from(reviews, ([id, { result, note, nextReviewDueDate }]) => ({
      id, result, note: note?.trim() ? note : null, nextReviewDueDate
    }));
    const scope = updateScope(orgId);
    let statement = reviewUpdateStatements.get(scope.sql);
    if (!statement) {
      // Decode the batch once so SQLite can seek by event ID.
      statement = db.prepare(
        `WITH reviews AS MATERIALIZED (
           SELECT value ->> 'id' AS event_id, value ->> 'result' AS result,
                  value ->> 'note' AS note, value ->> 'nextReviewDueDate' AS next_due_date
           FROM ${jsonArraySql(db, "?", true)}
         )
         UPDATE insight_events
         SET status = CASE
               WHEN insight_events.status IN ('WATCHING', 'FOLLOWED', 'IGNORED') THEN insight_events.status
               WHEN NULLIF(reviews.next_due_date, '') IS NOT NULL THEN 'REVIEW_PENDING'
               ELSE 'REVIEWED' END,
             review_result = reviews.result,
             review_due_date = COALESCE(reviews.next_due_date, insight_events.review_due_date),
             user_note = COALESCE(reviews.note, insight_events.user_note),
             updated_at = ?
         FROM reviews
         WHERE insight_events.id = reviews.event_id${scope.sql}
         RETURNING *`
      );
      reviewUpdateStatements.set(scope.sql, statement);
    }

    const reviewed: InsightEvent[] = [];
    withTransaction(db, () => {
      const rows = statement.all(JSON.stringify(updates), now, ...scope.params) as unknown as InsightEventRow[];
      const rowsById = new Map(rows.map((row) => [row.id, row]));
      const notes: { id: string; note: string }[] = [];
      for (const update of updates) {
        const row = rowsById.get(update.id);
        if (!row) continue;
        reviewed.push(mapInsightEvent(row));
        if (update.note !== null) notes.push({ id: row.id, note: update.note });
      }
      insertRowsInBatches(db, "INSERT INTO insight_event_notes (id, event_id, note, created_at, updated_at)",
        notes, ({ id, note }) => [randomUUID(), id, note, now, now]);
    });
    return reviewed;
  }

  return {
    listInsightEvents(params = {}) {
      const { sql: where, params: queryParams } = buildWhere(
        whereEventOrReviewedDate(params.date, params.reviewedOnDate),
        ...insightEventFilterConditions(db, params)
      );
      const limit = clampLimit(params.limit ?? 50);
      const offset = clampOffset(params.offset);
      const pagination = limit > 0
        ? (offset > 0 ? `LIMIT ${limit} OFFSET ${offset}` : `LIMIT ${limit}`)
        : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
      return (
        db
          .prepare(
            `SELECT * FROM insight_events ${where}
             ${buildInsightEventOrderBy(db, params.sortBy)}
             ${pagination}`
          )
          .all(...queryParams) as unknown as InsightEventRow[]
      ).map(mapInsightEvent);
    },

    findSnapshotDiffEventCandidates(orgId, date, asins, eventTypes = ["RATING_DROP", "LISTING_CHANGED"]) {
      if (asins.length === 0 || eventTypes.length === 0) return [];
      findSnapshotDiffCandidatesStatement ??= db.prepare(
        `SELECT id, asin, event_type, category_id FROM insight_events
         WHERE org_id = ? AND event_date = ? AND event_type IN (SELECT value FROM ${jsonArraySql(db, "?")})
           AND asin IN (SELECT value FROM ${jsonArraySql(db, "?")})
         ${buildInsightEventOrderBy(db, undefined)}`
      );
      const rows = findSnapshotDiffCandidatesStatement.all(orgId, date, JSON.stringify(eventTypes), JSON.stringify(asins)) as unknown as
        Pick<InsightEventRow, "id" | "asin" | "event_type" | "category_id">[];
      return rows.map((row) => ({
        id: row.id,
        eventDate: date,
        asin: row.asin,
        eventType: row.event_type,
        categoryId: row.category_id
      }));
    },

    getInsightEvent(id, orgId) {
      const row = orgId === undefined
        ? (getEventStatement ??= db.prepare("SELECT * FROM insight_events WHERE id = ?")).get(id)
        : (getScopedEventStatement ??= db.prepare("SELECT * FROM insight_events WHERE id = ? AND org_id = ?")).get(id, orgId);
      return row ? mapInsightEvent(row as unknown as InsightEventRow) : null;
    },

    listInsightEventNotes(eventId, orgId) {
      const organizationJoin = orgId === undefined
        ? ""
        : "INNER JOIN insight_events ie ON ie.id = notes.event_id AND ie.org_id = ?";
      return (
        db
          .prepare(
            `SELECT notes.* FROM insight_event_notes notes
             ${organizationJoin}
             WHERE notes.event_id = ?
             ORDER BY notes.created_at DESC, ${db.dialect === "postgres" ? "notes.note_order" : "notes.rowid"} DESC`
          )
          .all(...(orgId === undefined ? [eventId] : [orgId, eventId])) as unknown as InsightEventNoteRow[]
      ).map(mapInsightEventNote);
    },

    /**
     * Dashboard "今日必须关注 N 件事" feed: returns the highest-priority
     * actionable events for a given date, deduping to one entry per ASIN
     * (the highest-scoring event wins when one ASIN has multiple triggers).
     *
     * Sorting precedence:
     *   1. event_level weight (P0 > P1)
     *   2. isCoreCompetitor events get a +1 tier boost
     *   3. absolute rankChange (large movers first)
     *   4. eventType priority (COUPON_ADDED, PRICE_DROP, RANK_SURGE,
     *      NEW_PRODUCT_BREAKOUT, LOW_REVIEW_HIGH_RANK, CORE_COMPETITOR_RISK)
     *   5. score_total as final tiebreaker
     */
    listTopInsights(date, limit = 5, filters = {}, orgId) {
      const cap = clampLimit(limit);
      const { sql: where, params } = buildTopInsightWhere(db, date, filters, orgId);
      const rows = db
        .prepare(
          `SELECT * FROM insight_events
           ${where}
           ORDER BY
            CASE event_level WHEN 'P0' THEN 3 WHEN 'P1' THEN 2 ELSE 1 END DESC,
            score_total DESC,
            updated_at DESC,
            id ASC
           LIMIT ?`
        )
        .all(...params, cap * 4) as unknown as InsightEventRow[];
      const mapped = rows.map(mapInsightEvent);

      const TYPE_PRIORITY: Partial<Record<InsightEvent["eventType"], number>> = {
        CORE_COMPETITOR_RISK: 7,
        LOW_REVIEW_HIGH_RANK: 6,
        NEW_PRODUCT_BREAKOUT: 5,
        COUPON_ADDED: 4,
        PRICE_DROP: 4,
        RANK_SURGE: 3
      };
      const LEVEL_WEIGHT: Record<InsightEvent["eventLevel"], number> = { P0: 3, P1: 2, P2: 1 };

      type Scored = { event: InsightEvent; score: number };
      const scored: Scored[] = mapped.map((event) => {
        const rankBoost = Math.abs(event.evidence.rankChange ?? 0) / 50;
        const typeBoost = TYPE_PRIORITY[event.eventType] ?? 0;
        const coreBoost = event.evidence.isCoreCompetitor ? 1 : 0;
        // Composite score: level weight (3) * 10 + type priority + rank boost + core flag.
        // 30 / 30 / 10 / 1 are the maximum contributions.
        const score = LEVEL_WEIGHT[event.eventLevel] * 10 + typeBoost + rankBoost + coreBoost;
        return { event, score };
      });
      scored.sort((left, right) => {
        const primary = right.score - left.score;
        if (primary !== 0) return primary;
        return right.event.scoreTotal - left.event.scoreTotal;
      });

      // Dedup by ASIN — keep the first (highest-scored) entry per ASIN.
      const seen = new Set<string>();
      const result: InsightEvent[] = [];
      for (const entry of scored) {
        const asin = entry.event.asin;
        if (asin === null || seen.has(asin)) continue;
        seen.add(asin);
        result.push(entry.event);
        if (result.length >= cap) break;
      }
      return result;
    },

    listTopInsightFilterOptions(date, orgId) {
      const { sql: where, params } = buildTopInsightWhere(db, date, {}, orgId);
      const rows = db
        .prepare(
          `SELECT
            ${jsonPropertySql(db, "evidence_json", "marketplace")} AS marketplace,
            ${jsonPropertySql(db, "evidence_json", "categoryName")} AS category_name,
            brand,
            assignee
           FROM insight_events
           ${where}`
        )
        .all(...params) as unknown as TopInsightFilterRow[];
      return {
        marketplaces: uniqueSorted(rows.map((row) => row.marketplace)),
        categoryNames: uniqueSorted(rows.map((row) => row.category_name)),
        brands: uniqueSorted(rows.map((row) => row.brand)),
        assignees: uniqueSorted(rows.map((row) => row.assignee))
      };
    },

    upsertInsightEvent(event) {
      upsertEventStatement ??= db.prepare(
        `${insightEventInsertSql}
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ${insightEventConflictSql} RETURNING *`
      );
      const row = upsertEventStatement.get(...bindInsightEvent(event)) as unknown as InsightEventRow;
      return mapInsightEvent(row);
    },

    upsertInsightEvents(events) {
      if (events.length === 0) return [];
      const persisted: InsightEvent[] = [];
      const key = (event: InsightEventInput) => scopedInsightEventId(event.id, event.orgId ?? 1);
      withTransaction(db, () => insertRowsInBatches(
        db, insightEventInsertSql, events, bindInsightEvent,
        { sql: insightEventConflictSql, key },
        (batch, rows) => {
          const rowsById = new Map((rows as unknown as InsightEventRow[]).map((row) => [row.id, row]));
          for (const event of batch) {
            persisted.push(mapInsightEvent(rowsById.get(key(event))!));
          }
        }
      ));
      return persisted;
    },

    updateInsightEventStatus(id, status, reviewDueDate, orgId) {
      const scope = updateScope(orgId);
      if (reviewDueDate !== undefined) {
        db.prepare(`UPDATE insight_events SET status = ?, review_due_date = ?, updated_at = ? WHERE id = ?${scope.sql}`)
          .run(status, reviewDueDate, nowIso(), id, ...scope.params);
      } else {
        db.prepare(`UPDATE insight_events SET status = ?, updated_at = ? WHERE id = ?${scope.sql}`)
          .run(status, nowIso(), id, ...scope.params);
      }
      return this.getInsightEvent(id, orgId);
    },

    updateInsightEventAssignee(id, assignee, orgId) {
      const scope = updateScope(orgId);
      db.prepare(`UPDATE insight_events SET assignee = ?, updated_at = ? WHERE id = ?${scope.sql}`)
        .run(normalizeAssignee(assignee), nowIso(), id, ...scope.params);
      return this.getInsightEvent(id, orgId);
    },

    updateInsightEventNote(id, note, orgId) {
      const now = nowIso();
      // 同样把空字符串 / 纯空白归一为 null。但 null 在这里是"未提供"语义,
      // 不应覆盖已有的 user_note——否则前端清空输入框会把历史备注一并刷掉。
      // 只有真的提供了非空内容才执行 UPDATE + 写 history。
      const normalizedNote = note && note.trim().length > 0 ? note : null;
      if (normalizedNote === null) {
        return this.getInsightEvent(id, orgId);
      }
      const scope = updateScope(orgId);
      withTransaction(db, () => {
        const result = db.prepare(`UPDATE insight_events SET user_note = ?, updated_at = ? WHERE id = ?${scope.sql}`)
          .run(normalizedNote, now, id, ...scope.params);
        if (result.changes === 0) return;
        db.prepare("INSERT INTO insight_event_notes (id, event_id, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(
          randomUUID(),
          id,
          normalizedNote,
          now,
          now
        );
      });
      return this.getInsightEvent(id, orgId);
    },

    listReviewDueEvents(date, params = {}) {
      // 状态白名单:只把系统仍然"需要自动复盘"的事件拉出来。
      // 之前 `status != 'REVIEWED'` 把 WATCHING / FOLLOWED / IGNORED 一并捞回,
      // 然后 markInsightEventReviewed 会把用户手动设的状态强制刷成 REVIEW_PENDING/REVIEWED,
      // 用户的"已忽略"决定被悄悄覆盖。
      const { sql: where, params: queryParams } = buildWhere(
        whereLte("review_due_date", date),
        { clause: "review_due_date IS NOT NULL" },
        { clause: "status IN ('TODO','REVIEW_PENDING')" },
        ...insightEventFilterConditions(db, params)
      );
      const limit = clampLimit(params.limit);
      const offset = clampOffset(params.offset);
      const pagination = limit > 0
        ? (offset > 0 ? `LIMIT ${limit} OFFSET ${offset}` : `LIMIT ${limit}`)
        : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
      return (
        db
          .prepare(
            `SELECT * FROM insight_events ${where}
             ${buildReviewDueOrderBy(db, params.sortBy)}
             ${pagination}`
          )
          .all(...queryParams) as unknown as InsightEventRow[]
      ).map(mapInsightEvent);
    },

    /**
     * Dashboard trend buckets, aggregated in SQL. The row-based equivalent maps
     * every event of every day in the window (and every due event, cumulatively)
     * through `mapInsightEvent` — two JSON payloads per row — only to count five
     * columns of them. Two grouped queries return the same numbers:
     *  - one `GROUP BY event_date` over the window for total/open/P0/reviewed/
     *    validated counters;
     *  - one `GROUP BY review_due_date` over the backlog up to the window end,
     *    prefix-summed per day (the original predicate is
     *    `review_due_date <= day`, so buckets are cumulative).
     */
    summarizeInsightEventTrend(dates, params = {}) {
      if (dates.length === 0) return [];
      let start = dates[0];
      let end = dates[0];
      for (const date of dates) {
        if (date < start) start = date;
        if (date > end) end = date;
      }

      const dailyWhere = buildWhere(
        whereGte("event_date", start),
        whereLte("event_date", end),
        ...insightEventFilterConditions(db, params)
      );
      const dailyRows = db.prepare(
        `SELECT event_date AS day,
          COUNT(*) AS total_count,
          SUM(CASE WHEN status IN ('TODO','WATCHING','REVIEW_PENDING') THEN 1 ELSE 0 END) AS open_count,
          SUM(CASE WHEN event_level = 'P0' THEN 1 ELSE 0 END) AS p0_count,
          SUM(CASE WHEN review_result IS NOT NULL THEN 1 ELSE 0 END) AS reviewed_count,
          SUM(CASE WHEN review_result IN ('CONFIRMED','CONTINUING') THEN 1 ELSE 0 END) AS validated_count
         FROM insight_events ${dailyWhere.sql}
         GROUP BY event_date`
      ).all(...dailyWhere.params) as unknown as InsightEventTrendAggregateRow[];
      const dailyByDate = new Map<string, InsightEventTrendAggregateRow>();
      for (const row of dailyRows) dailyByDate.set(String(row.day), row);

      const dueWhere = buildWhere(
        whereLte("review_due_date", end),
        { clause: "review_due_date IS NOT NULL" },
        { clause: "status IN ('TODO','REVIEW_PENDING')" },
        ...insightEventFilterConditions(db, params)
      );
      const dueBuckets = (
        db.prepare(
          `SELECT review_due_date AS bucket, COUNT(*) AS total
           FROM insight_events ${dueWhere.sql}
           GROUP BY review_due_date`
        ).all(...dueWhere.params) as unknown as ReviewDueBucketRow[]
      )
        .map((row) => ({ bucket: String(row.bucket), total: Number(row.total) }))
        .sort((left, right) => (left.bucket < right.bucket ? -1 : left.bucket > right.bucket ? 1 : 0));

      return dates.map((date) => {
        const daily = dailyByDate.get(date);
        const totalCount = daily ? Number(daily.total_count) : 0;
        const openCount = daily ? Number(daily.open_count) : 0;
        let reviewDueCount = 0;
        for (const bucket of dueBuckets) {
          if (bucket.bucket > date) break;
          reviewDueCount += bucket.total;
        }
        return {
          date,
          totalCount,
          openCount,
          closedCount: totalCount - openCount,
          reviewDueCount,
          p0Count: daily ? Number(daily.p0_count) : 0,
          reviewedCount: daily ? Number(daily.reviewed_count) : 0,
          validatedCount: daily ? Number(daily.validated_count) : 0
        };
      });
    },

    /**
     * 原子认领一批 due events 用于复盘:在单个事务内 INSERT INTO insight_review_claims,
     * 避免两个 evaluator / 一次 worker 重启重复评同一批。已存在的 claim 行不重复插入
     * (ON CONFLICT DO NOTHING),所以同一 due event 不会被两个 claim_id 同时拿到。
     *
     * 在执行 claim 之前会清理 claimed_at 超过 1 小时的 stale claims(防止 evaluator 中途
     * 崩溃把事件永久卡在 in-flight 状态)。
     */
    claimReviewDueEvents(date, claimId, options = {}) {
      const limit = clampLimit(options.limit ?? 200);
      const claimed: InsightEvent[] = [];
      withTransaction(db, () => {
        const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        db.prepare("DELETE FROM insight_review_claims WHERE claimed_at < ?").run(oneHourAgo);
        const { sql: where, params: whereParams } = buildWhere(
          whereEq("org_id", options.orgId),
          whereLte("review_due_date", date),
          { clause: "review_due_date IS NOT NULL" },
          { clause: "status IN ('TODO','REVIEW_PENDING')" },
          options.categoryId !== undefined ? whereEq("category_id", options.categoryId) : null,
          { clause: "NOT EXISTS (SELECT 1 FROM insight_review_claims c WHERE c.event_id = insight_events.id)" }
        );
        db.prepare(
          `INSERT INTO insight_review_claims (event_id, claimed_at, claim_id)
           SELECT id, ?, ? FROM insight_events ${where}
           ORDER BY review_due_date ASC,
            CASE event_level WHEN 'P0' THEN 3 WHEN 'P1' THEN 2 ELSE 1 END DESC,
            score_total DESC,
            id ASC
           ${limit > 0 ? `LIMIT ${limit}` : ""}
           ON CONFLICT DO NOTHING`
        ).run(nowIso(), claimId, ...whereParams);
        const rows = db
          .prepare(
            `SELECT ie.* FROM insight_events ie
             INNER JOIN insight_review_claims c ON c.event_id = ie.id
             WHERE c.claim_id = ?
             ORDER BY ie.review_due_date ASC,
              CASE ie.event_level WHEN 'P0' THEN 3 WHEN 'P1' THEN 2 ELSE 1 END DESC,
              ie.score_total DESC,
              ie.id ASC`
          )
          .all(claimId) as unknown as InsightEventRow[];
        for (const row of rows) {
          claimed.push(mapInsightEvent(row));
        }
      });
      return claimed;
    },

    releaseReviewClaim(claimId) {
      db.prepare("DELETE FROM insight_review_claims WHERE claim_id = ?").run(claimId);
    },

    markInsightEventReviewed(id, result, note, nextReviewDueDate = null, orgId) {
      return markInsightEventsReviewed(new Map([[id, { result, note: note ?? null, nextReviewDueDate }]]), orgId)[0] ?? null;
    },

    markInsightEventsReviewed,

    listAsinWatchStates(orgId = 1, asins) {
      if (asins?.length === 0) return [];
      const { sql: where, params } = buildWhere(
        { clause: "org_id = ?", param: orgId },
        asins && { clause: `asin IN (SELECT value FROM ${jsonArraySql(db, "?")})`, param: JSON.stringify(asins) }
      );
      return (
        db
          .prepare(
            `SELECT * FROM asin_watch_states
             ${where}
             ORDER BY CASE watch_level WHEN 'CORE' THEN 1 WHEN 'POTENTIAL' THEN 2 WHEN 'NORMAL' THEN 3 ELSE 4 END,
              COALESCE(last_event_date, first_watch_date) DESC,
              asin`
          )
          .all(...params) as unknown as AsinWatchStateRow[]
      ).map(mapAsinWatchState);
    },

    upsertAsinWatchState(state) {
      const now = nowIso();
      const orgId = state.orgId ?? 1;
      const createdAt = state.createdAt ?? now;
      const updatedAt = state.updatedAt ?? now;
      db.prepare(
        `INSERT INTO asin_watch_states
         (org_id, asin, watch_level, watch_reason, first_watch_date, last_event_date, note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(org_id, asin) DO UPDATE SET
          watch_level = excluded.watch_level,
          watch_reason = excluded.watch_reason,
          last_event_date = excluded.last_event_date,
          note = COALESCE(excluded.note, asin_watch_states.note),
          updated_at = excluded.updated_at`
      ).run(
        orgId,
        state.asin,
        state.watchLevel,
        state.watchReason,
        state.firstWatchDate,
        state.lastEventDate,
        state.note,
        createdAt,
        updatedAt
      );
      const row = db.prepare("SELECT * FROM asin_watch_states WHERE org_id = ? AND asin = ?")
        .get(orgId, state.asin) as AsinWatchStateRow | undefined;
      if (!row) {
        throw new Error(`ASIN watch state ${state.asin} not found after upsert`);
      }
      return mapAsinWatchState(row);
    }
  };
}

function buildInsightEventOrderBy(db: StoreDatabase, sortBy: InsightEventSortKey | undefined): string {
  if (sortBy === "score") {
    return `ORDER BY score_total DESC, ${insightEventLevelOrderSql} DESC, updated_at DESC, id ASC`;
  }
  if (sortBy === "level") {
    return `ORDER BY ${insightEventLevelOrderSql} DESC, score_total DESC, updated_at DESC, id ASC`;
  }
  if (sortBy === "rankChange") {
    return `ORDER BY COALESCE(${jsonNumberSql(db, "evidence_json", "rankChange")}, ${insightEventMissingNumericSortValue}) DESC, score_total DESC, id ASC`;
  }
  if (sortBy === "reviewChange") {
    return `ORDER BY COALESCE(${jsonNumberSql(db, "evidence_json", "reviewCountChange")}, ${insightEventMissingNumericSortValue}) DESC, score_total DESC, id ASC`;
  }
  if (sortBy === "createdAt") {
    return "ORDER BY created_at DESC, score_total DESC, id ASC";
  }
  return `ORDER BY event_date DESC, ${insightEventLevelOrderSql} DESC, score_total DESC, updated_at DESC, id ASC`;
}

function whereEventOrReviewedDate(date: string | undefined, includeReviewedOnDate: boolean | undefined): WhereBuilder | null {
  if (!date) return null;
  if (!includeReviewedOnDate) return whereEq("event_date", date);
  // `substr(updated_at, 1, 10) = ?` is not indexable, so the planner abandoned the
  // OR and full-scanned the table. A half-open range over the ISO timestamp is
  // equivalent (every stored value is `YYYY-MM-DD…`, and a string is always
  // greater than its own prefix) and lets SQLite use idx_insight_events_updated_at
  // via MULTI-INDEX OR. Verified identical row sets against the substr form.
  return {
    clause: "(event_date = ? OR (review_result IS NOT NULL AND updated_at >= ? AND updated_at < ?))",
    params: [date, date, nextIsoDate(date)]
  };
}

/** `2026-11-30` -> `2026-12-01`; the exclusive upper bound of a one-day range. */
function nextIsoDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    // Fall back to an upper bound that still brackets every value with this prefix.
    return `${date}~`;
  }
  parsed.setUTCDate(parsed.getUTCDate() + 1);
  return parsed.toISOString().slice(0, 10);
}

function buildTopInsightWhere(
  db: StoreDatabase,
  date: string,
  filters: TopInsightFilters = {},
  orgId?: number
): {
  sql: string;
  params: StoreValue[];
} {
  return buildWhere(
    whereEq("org_id", orgId),
    whereEq("event_date", date),
    { clause: "event_level IN ('P0','P1')" },
    { clause: "status IN ('TODO','WATCHING','REVIEW_PENDING')" },
    { clause: "asin IS NOT NULL" },
    filters.marketplace
      ? { clause: `${jsonPropertySql(db, "evidence_json", "marketplace")} = ?`, param: filters.marketplace }
      : null,
    filters.categoryName
      ? { clause: `${jsonPropertySql(db, "evidence_json", "categoryName")} = ?`, param: filters.categoryName }
      : null,
    whereEq("brand", filters.brand),
    whereEq("assignee", filters.assignee)
  );
}

function uniqueSorted(values: Array<string | null>): string[] {
  return Array.from(
    new Set(values.map((value) => value?.trim()).filter((value): value is string => Boolean(value)))
  ).sort((left, right) => left.localeCompare(right));
}

function buildReviewDueOrderBy(db: StoreDatabase, sortBy: InsightEventSortKey | undefined): string {
  if (sortBy) {
    return buildInsightEventOrderBy(db, sortBy);
  }
  return `ORDER BY review_due_date ASC, ${insightEventLevelOrderSql} DESC, score_total DESC, id ASC`;
}

function bindInsightEvent(event: InsightEventInput): StoreValue[] {
  const now = nowIso();
  const orgId = event.orgId ?? 1;
  return [
    scopedInsightEventId(event.id, orgId),
    orgId,
    event.eventDate,
    event.asin,
    event.brand,
    event.categoryId,
    event.keywordId,
    event.eventType,
    event.eventLevel,
    event.eventTitle,
    event.eventSummary,
    JSON.stringify(event.attributionTags),
    JSON.stringify(event.evidence),
    event.scoreTotal,
    event.scoreLevel,
    JSON.stringify(event.scoreBreakdown),
    event.suggestedAction,
    event.status,
    normalizeAssignee(event.assignee ?? null),
    event.reviewDueDate,
    event.reviewResult,
    event.userNote,
    event.createdAt ?? now,
    event.updatedAt ?? now
  ];
}

function mapInsightEvent(row: InsightEventRow): InsightEvent {
  return {
    id: row.id,
    orgId: row.org_id,
    eventDate: row.event_date,
    asin: row.asin,
    brand: row.brand,
    categoryId: row.category_id,
    keywordId: row.keyword_id,
    eventType: row.event_type,
    eventLevel: row.event_level,
    eventTitle: row.event_title,
    eventSummary: row.event_summary,
    attributionTags: parseJsonArray<InsightEvent["attributionTags"][number]>(row.attribution_tags_json),
    evidence: parseJsonObject<InsightEvidence>(row.evidence_json, { marketplace: "", evidenceItems: [] }),
    scoreTotal: row.score_total,
    scoreLevel: row.score_level,
    scoreBreakdown: parseJsonObject<InsightScoreBreakdown>(row.score_breakdown_json, emptyBreakdown),
    suggestedAction: row.suggested_action,
    status: row.status,
    assignee: row.assignee,
    reviewDueDate: row.review_due_date,
    reviewResult: row.review_result,
    userNote: row.user_note,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapInsightEventNote(row: InsightEventNoteRow): InsightEventNote {
  return {
    id: row.id,
    eventId: row.event_id,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function normalizeAssignee(assignee: string | null): string | null {
  const trimmed = assignee?.trim();
  return trimmed ? trimmed : null;
}

function mapAsinWatchState(row: AsinWatchStateRow): AsinWatchState {
  return {
    orgId: row.org_id,
    asin: row.asin,
    watchLevel: row.watch_level,
    watchReason: row.watch_reason,
    firstWatchDate: row.first_watch_date,
    lastEventDate: row.last_event_date,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function parseJsonObject<T>(value: string, fallback: T): T {
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function scopedInsightEventId(id: string, orgId: number): string {
  if (orgId === 1 || id.startsWith(`org:${orgId}|`)) return id;
  return `org:${orgId}|${id}`;
}

function updateScope(orgId: number | undefined): { sql: string; params: StoreValue[] } {
  return orgId === undefined
    ? { sql: "", params: [] }
    : { sql: " AND org_id = ?", params: [orgId] };
}
