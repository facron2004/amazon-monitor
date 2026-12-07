import type { StoreDatabase, StoreValue } from "./store-database.js";
import type {
  ProductDataFreshness,
  ProductReview,
  ProductReviewSyncState,
  ProductSyncStatus,
  ReviewSentiment,
  ReviewVocListFilter,
  ReviewVocSummary,
  UpsertProductReviewInput,
  UpsertProductReviewSyncStateInput
} from "@amazon-monitor/shared";
import {
  buildReviewVocSummary,
  inferReviewSentiment,
  normalizeReviewTopics,
  reviewVocWindowDays,
  type ReviewVocWindowStats
} from "../services/review-voc-service.js";
import { buildWhere, clampLimit, clampOffset, insertRowsInBatches, jsonArraySql, nowIso, offsetStoreDate, whereEq, withTransaction, type WhereBuilder } from "./sql-utils.js";
import type { Store } from "./types.js";

type ReviewVocStoreMethods = Pick<
  Store,
  "upsertProductReview" | "upsertProductReviews" | "listProductReviews" | "listProductReviewThemeSamples"
  | "getReviewVocSummary" | "listReviewVocSummaries"
  | "countProductReviews"
  | "getProductReviewSyncState" | "upsertProductReviewSyncState"
>;

interface ProductReviewRow {
  id: number;
  product_id: number;
  review_date: string;
  external_review_id: string;
  rating: number;
  title: string;
  body: string;
  reviewer_name: string | null;
  variant: string | null;
  verified_purchase: number;
  helpful_votes: number | null;
  sentiment: string;
  topics_json: string;
  data_source: string;
  last_synced_at: string | null;
  sync_status: string;
  sync_error: string | null;
  created_at: string;
}

interface ReviewProductRow {
  product_id: number;
  org_id: number;
  sku: string;
  asin: string;
  marketplace: string;
  brand: string | null;
  product_title: string;
  data_source: string;
  last_synced_at: string | null;
  sync_status: string;
  sync_error: string | null;
}

const productReviewInsertSql = `INSERT INTO own_product_reviews
  (product_id, review_date, external_review_id, rating, title, body, reviewer_name,
   variant, verified_purchase, helpful_votes, sentiment, topics_json, data_source,
   last_synced_at, sync_status, sync_error, created_at)`;

const productReviewConflict = {
  sql: `ON CONFLICT(product_id, review_date, external_review_id, title, body) DO UPDATE SET
    rating = excluded.rating,
    reviewer_name = excluded.reviewer_name,
    variant = excluded.variant,
    verified_purchase = excluded.verified_purchase,
    helpful_votes = excluded.helpful_votes,
    sentiment = excluded.sentiment,
    topics_json = excluded.topics_json,
    data_source = excluded.data_source,
    last_synced_at = excluded.last_synced_at,
    sync_status = excluded.sync_status,
    sync_error = excluded.sync_error`,
  key: (input: UpsertProductReviewInput) => JSON.stringify([
    input.productId, input.reviewDate, input.externalReviewId ?? "", input.title, input.body
  ])
};

function bindProductReview(input: UpsertProductReviewInput, now: string): StoreValue[] {
  const sentiment = input.sentiment ?? inferReviewSentiment(input.rating, input.title, input.body);
  const topics = normalizeReviewTopics(input.topics, input.title, input.body);
  return [
    input.productId, input.reviewDate, input.externalReviewId ?? "", input.rating, input.title, input.body,
    input.reviewerName ?? null, input.variant ?? null, input.verifiedPurchase ? 1 : 0, input.helpfulVotes ?? null,
    sentiment, JSON.stringify(topics), input.dataSource ?? "manual", input.lastSyncedAt ?? now,
    input.syncStatus ?? "manual", input.syncError ?? null, now
  ];
}

export function createReviewVocStore(db: StoreDatabase): ReviewVocStoreMethods {
  return {
    upsertProductReview(input) {
      const row = db.prepare(
        `${productReviewInsertSql} VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ${productReviewConflict.sql} RETURNING *`
      ).get(...bindProductReview(input, nowIso())) as unknown as ProductReviewRow;
      return mapProductReview(row);
    },

    upsertProductReviews(inputs) {
      if (inputs.length === 0) return;
      const now = nowIso();
      withTransaction(db, () => insertRowsInBatches(db, productReviewInsertSql, inputs,
        (input) => bindProductReview(input, now), productReviewConflict));
    },

    countProductReviews(productId) {
      const row = db
        .prepare(`SELECT COUNT(*) AS total FROM own_product_reviews WHERE product_id = ?`)
        .get(productId) as { total: number } | undefined;
      return Number(row?.total ?? 0);
    },

    listProductReviews(filter = {}) {
      const rows = listReviewRows(db, filter, "r.*") as unknown as ProductReviewRow[];
      return rows.map(mapProductReview);
    },

    listProductReviewThemeSamples(orgId, startDate, limit) {
      return listReviewRows(db, { orgId, startDate, limit }, "r.title, r.body, r.rating") as unknown as
        Array<Pick<ProductReview, "title" | "body" | "rating">>;
    },

    getReviewVocSummary(productId, filter = {}) {
      const product = getProductRow(db, productId, filter.orgId);
      if (!product) return null;
      return summarizeProducts(db, [product], filter)[0] ?? null;
    },

    listReviewVocSummaries(filter = {}) {
      return summarizeProducts(db, listProductRows(db, filter), filter);
    },

    getProductReviewSyncState(productId, orgId) {
      const row = db.prepare(
        `SELECT s.* FROM own_product_review_sync s
         JOIN own_products p ON p.id = s.product_id
         WHERE s.product_id = ? AND (CAST(? AS TEXT) IS NULL OR p.org_id = ?)
         LIMIT 1`
      ).get(productId, orgId ?? null, orgId ?? null) as unknown as ProductReviewSyncRow | undefined;
      return row ? mapProductReviewSyncState(row) : null;
    },

    upsertProductReviewSyncState(input) {
      // Resolve omitted fields against the row at write time. Nullable fields
      // use separate presence flags so an explicit null still clears them.
      const row = db.prepare(
        `INSERT INTO own_product_review_sync
         (product_id, org_id, last_attempt_at, last_success_at, next_due_at, review_count,
          sync_status, sync_error, blocked_count, blocked_until, updated_at)
         SELECT id, org_id, ?, ?, ?, ?, ?, ?, ?, ?, ?
         FROM own_products WHERE id = ?
         ON CONFLICT(product_id) DO UPDATE SET
          last_attempt_at = CASE WHEN ? = 1 THEN excluded.last_attempt_at ELSE own_product_review_sync.last_attempt_at END,
          last_success_at = CASE WHEN ? = 1 THEN excluded.last_success_at ELSE own_product_review_sync.last_success_at END,
          next_due_at = CASE WHEN ? = 1 THEN excluded.next_due_at ELSE own_product_review_sync.next_due_at END,
          review_count = CASE WHEN ? = 1 THEN excluded.review_count ELSE own_product_review_sync.review_count END,
          sync_status = CASE WHEN ? = 1 THEN excluded.sync_status ELSE own_product_review_sync.sync_status END,
          sync_error = CASE WHEN ? = 1 THEN excluded.sync_error ELSE own_product_review_sync.sync_error END,
          blocked_count = CASE WHEN ? = 1 THEN excluded.blocked_count ELSE own_product_review_sync.blocked_count END,
          blocked_until = CASE WHEN ? = 1 THEN excluded.blocked_until ELSE own_product_review_sync.blocked_until END,
          updated_at = excluded.updated_at
         RETURNING *`
      ).get(
        input.lastAttemptAt ?? null, input.lastSuccessAt ?? null, input.nextDueAt ?? null,
        input.reviewCount ?? 0, input.syncStatus ?? "pending", input.syncError ?? null,
        input.blockedCount ?? 0, input.blockedUntil ?? null, nowIso(), input.productId,
        Number(input.lastAttemptAt !== undefined), Number(input.lastSuccessAt !== undefined),
        Number(input.nextDueAt !== undefined), Number(input.reviewCount != null),
        Number(input.syncStatus != null), Number(input.syncError !== undefined),
        Number(input.blockedCount != null), Number(input.blockedUntil !== undefined)
      ) as unknown as ProductReviewSyncRow | undefined;
      if (!row) {
        throw Object.assign(new Error(`Product ${input.productId} not found`), { statusCode: 404 });
      }
      return mapProductReviewSyncState(row);
    }
  };
}

interface ProductReviewSyncRow {
  product_id: number;
  org_id: number;
  last_attempt_at: string | null;
  last_success_at: string | null;
  next_due_at: string | null;
  review_count: number;
  sync_status: string;
  sync_error: string | null;
  blocked_count: number;
  blocked_until: string | null;
  updated_at: string | null;
}

function mapProductReviewSyncState(row: ProductReviewSyncRow): ProductReviewSyncState {
  return {
    productId: row.product_id,
    orgId: row.org_id,
    lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at,
    nextDueAt: row.next_due_at,
    reviewCount: row.review_count,
    syncStatus: mapSyncStatus(row.sync_status),
    syncError: row.sync_error,
    blockedCount: row.blocked_count,
    blockedUntil: row.blocked_until
  };
}

/**
 * Patch semantics for the sync-state upsert: `undefined` keeps the stored
 * value, an explicit value — including null — replaces it.
 */
const RECENT_REVIEW_LIMIT = 10;
const TOPIC_LIMIT = 8;
const TOPIC_SAMPLE_LIMIT = 3;

interface WindowCountRow {
  product_id: number;
  review_count: number;
  negative_count: number;
  neutral_count: number;
  positive_count: number;
  rating_sum: number;
}

interface WindowTopicRow {
  product_id: number;
  topic: string;
  mention_count: number;
  negative_count: number;
  sample_review_ids: string | null;
}

/**
 * One pass over the window for every product on the page. Counts, averages,
 * and topics cover the whole window; only the displayed recent reviews are
 * capped. `q` matches product fields or review text inside the same window.
 */
function summarizeProducts(db: StoreDatabase, products: ReviewProductRow[], filter: ReviewVocListFilter): ReviewVocSummary[] {
  if (products.length === 0) return [];
  const productIds = products.map((product) => product.product_id);
  const counts = loadWindowCounts(db, productIds, filter);
  const topics = loadWindowTopics(db, productIds, filter);
  const recent = loadRecentReviews(db, productIds, filter);
  const date = filter.date ?? filter.endDate;
  return products.map((product) => {
    const count = counts.get(product.product_id);
    const latest = recent.get(product.product_id)?.[0];
    const windowStats: ReviewVocWindowStats = {
      reviewCount: count?.review_count ?? 0,
      negativeCount: count?.negative_count ?? 0,
      neutralCount: count?.neutral_count ?? 0,
      positiveCount: count?.positive_count ?? 0,
      ratingSum: count?.rating_sum ?? 0,
      topTopics: topics.get(product.product_id) ?? [],
      recentReviews: recent.get(product.product_id) ?? []
    };
    return buildReviewVocSummary({
      product: {
        productId: product.product_id,
        orgId: product.org_id,
        sku: product.sku,
        asin: product.asin,
        marketplace: product.marketplace,
        brand: product.brand,
        productTitle: product.product_title
      },
      windowStats,
      date,
      freshness: resolveFreshness(product, latest)
    });
  });
}

function loadWindowCounts(
  db: StoreDatabase,
  productIds: number[],
  filter: ReviewVocListFilter
): Map<number, WindowCountRow> {
  const range = reviewDateRange(filter);
  const scope = productIdScope(productIds);
  const { sql, params } = buildWhere(scope, range);
  const rows = db.prepare(
    `SELECT r.product_id,
      COUNT(*) AS review_count,
      SUM(CASE WHEN r.sentiment = 'negative' THEN 1 ELSE 0 END) AS negative_count,
      SUM(CASE WHEN r.sentiment = 'neutral' THEN 1 ELSE 0 END) AS neutral_count,
      SUM(CASE WHEN r.sentiment = 'positive' THEN 1 ELSE 0 END) AS positive_count,
      COALESCE(SUM(r.rating), 0) AS rating_sum
     FROM own_product_reviews r
     ${sql}
     GROUP BY r.product_id`
  ).all(...params) as unknown as WindowCountRow[];
  return new Map(rows.map((row) => [row.product_id, row]));
}

function loadWindowTopics(
  db: StoreDatabase,
  productIds: number[],
  filter: ReviewVocListFilter
): Map<number, ReviewVocWindowStats["topTopics"]> {
  const range = reviewDateRange(filter);
  const sampleRange = reviewDateRange(filter, "sample");
  const scope = productIdScope(productIds);
  const validJson = (column: string) => db.dialect === "postgres" ? `${column} IS JSON ARRAY` : `json_valid(${column})`;
  const jsonTopics = (column: string) => jsonArraySql(db, db.dialect === "postgres"
    ? `CASE WHEN ${validJson(column)} THEN ${column} ELSE '[]' END`
    : column);
  const { sql, params } = buildWhere(scope, { clause: validJson("r.topics_json") }, range);
  const rows = db.prepare(
    `SELECT product_id, topic, mention_count, negative_count, sample_review_ids
     FROM (
       SELECT r.product_id,
         je.value AS topic,
         COUNT(*) AS mention_count,
         SUM(CASE WHEN r.sentiment = 'negative' THEN 1 ELSE 0 END) AS negative_count,
         (
           SELECT ${db.dialect === "postgres" ? "string_agg(CAST(sample.id AS text), ',')" : "GROUP_CONCAT(sample.id, ',')"}
           FROM (
             SELECT sample.id
             FROM own_product_reviews sample, ${jsonTopics("sample.topics_json")} sample_topic
             WHERE sample.product_id = r.product_id
               AND sample_topic.value = je.value
               AND ${validJson("sample.topics_json")}
               ${sampleRange ? `AND ${sampleRange.clause}` : ""}
             ORDER BY sample.review_date DESC, sample.id DESC
             LIMIT ${TOPIC_SAMPLE_LIMIT}
           ) sample
         ) AS sample_review_ids,
         ROW_NUMBER() OVER (
           PARTITION BY r.product_id
           ORDER BY SUM(CASE WHEN r.sentiment = 'negative' THEN 1 ELSE 0 END) DESC, COUNT(*) DESC, je.value ASC
         ) AS topic_rank
       FROM own_product_reviews r, ${jsonTopics("r.topics_json")} je
       ${sql}
       GROUP BY r.product_id, je.value
     )
     WHERE topic_rank <= ?
     ORDER BY product_id, topic_rank`
  ).all(...(sampleRange?.params ?? []), ...params, TOPIC_LIMIT) as unknown as WindowTopicRow[];
  const topics = new Map<number, ReviewVocWindowStats["topTopics"]>();
  for (const row of rows) {
    const topic = typeof row.topic === "string" ? row.topic : "";
    if (!topic) continue;
    const bucket = topics.get(row.product_id) ?? [];
    bucket.push({
      topic,
      mentionCount: row.mention_count,
      negativeCount: row.negative_count,
      sampleReviewIds: parseIdList(row.sample_review_ids).slice(0, TOPIC_SAMPLE_LIMIT)
    });
    topics.set(row.product_id, bucket);
  }
  return topics;
}

function loadRecentReviews(
  db: StoreDatabase,
  productIds: number[],
  filter: ReviewVocListFilter
): Map<number, ProductReview[]> {
  const windowFilter = buildWhere(productIdScope(productIds), reviewDateRange(filter));
  const rows = db.prepare(
    `SELECT ranked.id, ranked.product_id, ranked.review_date, ranked.external_review_id, ranked.rating,
       ranked.title, ranked.body, ranked.reviewer_name, ranked.variant, ranked.verified_purchase,
       ranked.helpful_votes, ranked.sentiment, ranked.topics_json, ranked.data_source,
       ranked.last_synced_at, ranked.sync_status, ranked.sync_error, ranked.created_at
     FROM (
       SELECT r.*,
         ROW_NUMBER() OVER (
           PARTITION BY r.product_id
           ORDER BY r.review_date DESC, r.id DESC
         ) AS review_rank
       FROM own_product_reviews r
       ${windowFilter.sql}
     ) ranked
     WHERE ranked.review_rank <= ?
     ORDER BY ranked.review_date DESC, ranked.id DESC`
  ).all(...windowFilter.params, RECENT_REVIEW_LIMIT) as unknown as ProductReviewRow[];
  const reviews = new Map<number, ProductReview[]>();
  for (const row of rows) {
    const bucket = reviews.get(row.product_id) ?? [];
    bucket.push(mapProductReview(row));
    reviews.set(row.product_id, bucket);
  }
  return reviews;
}

function productIdScope(productIds: number[], column = "r.product_id"): WhereBuilder {
  return {
    clause: `${column} IN (${productIds.map(() => "?").join(", ")})`,
    params: productIds
  };
}

function listProductRows(db: StoreDatabase, filter: ReviewVocListFilter): ReviewProductRow[] {
  const { sql, params } = buildWhere(
    whereEq("p.org_id", filter.orgId),
    whereEq("p.id", filter.productId),
    summaryQWhere(filter)
  );
  const limit = clampLimit(filter.limit ?? 100);
  const offset = clampOffset(filter.offset);
  return db.prepare(
    `SELECT p.id AS product_id, p.org_id, p.sku, p.asin, p.marketplace, p.brand,
      p.title AS product_title, p.data_source, p.last_synced_at, p.sync_status, p.sync_error
     FROM own_products p
     ${sql}
     ORDER BY p.updated_at DESC, p.id DESC
     LIMIT ? OFFSET ?`
  ).all(...params, limit, offset) as unknown as ReviewProductRow[];
}

function getProductRow(db: StoreDatabase, productId: number, orgId: number | undefined): ReviewProductRow | null {
  const { sql, params } = buildWhere(whereEq("p.id", productId), whereEq("p.org_id", orgId));
  const row = db.prepare(
    `SELECT p.id AS product_id, p.org_id, p.sku, p.asin, p.marketplace, p.brand,
      p.title AS product_title, p.data_source, p.last_synced_at, p.sync_status, p.sync_error
     FROM own_products p
     ${sql}
     LIMIT 1`
  ).get(...params) as unknown as ReviewProductRow | undefined;
  return row ?? null;
}

function listReviewRows(db: StoreDatabase, filter: ReviewVocListFilter, columns: "r.*" | "r.title, r.body, r.rating") {
  const range = reviewDateRange(filter);
  const { sql, params } = buildWhere(
    whereEq("p.org_id", filter.orgId),
    whereEq("r.product_id", filter.productId),
    range,
    reviewQWhere(filter.q)
  );
  const limit = clampLimit(filter.limit ?? 100);
  const offset = clampOffset(filter.offset);
  return db.prepare(
    `SELECT ${columns}
     FROM own_product_reviews r
     JOIN own_products p ON p.id = r.product_id
     ${sql}
     ORDER BY r.review_date DESC, r.id DESC
     LIMIT ? OFFSET ?`
  ).all(...params, limit, offset);
}

function reviewDateRange(filter: ReviewVocListFilter, alias = "r"): WhereBuilder | null {
  const column = `${alias}.review_date`;
  if (filter.startDate || filter.endDate) {
    const clauses: string[] = [];
    const params: StoreValue[] = [];
    if (filter.startDate) {
      clauses.push(`${column} >= ?`);
      params.push(filter.startDate);
    }
    if (filter.endDate) {
      clauses.push(`${column} <= ?`);
      params.push(filter.endDate);
    }
    return { clause: clauses.join(" AND "), params };
  }
  if (!filter.date) return null;
  return {
    clause: `${column} <= ? AND ${column} >= ?`,
    params: [filter.date, offsetStoreDate(filter.date, -reviewVocWindowDays)]
  };
}

/**
 * Summary search matches product fields, or review title/body inside the same
 * date window the summary is computed from. Review-only matches outside that
 * window stay hidden so the queue does not list an empty VOC card.
 */
function summaryQWhere(filter: ReviewVocListFilter): WhereBuilder | null {
  const value = filter.q?.trim().toLowerCase();
  if (!value) return null;
  const pattern = `%${value}%`;
  const range = reviewDateRange(filter);
  const rangeSql = range ? ` AND ${range.clause}` : "";
  return {
    clause: `(LOWER(p.sku) LIKE ? OR LOWER(p.asin) LIKE ? OR LOWER(p.title) LIKE ? OR LOWER(COALESCE(p.brand, '')) LIKE ?
      OR EXISTS (
        SELECT 1 FROM own_product_reviews r
        WHERE r.product_id = p.id
          ${rangeSql}
          AND (LOWER(r.title) LIKE ? OR LOWER(r.body) LIKE ?)
      ))`,
    params: [pattern, pattern, pattern, pattern, ...(range?.params ?? []), pattern, pattern]
  };
}

function reviewQWhere(q: string | undefined): WhereBuilder | null {
  const value = q?.trim().toLowerCase();
  if (!value) return null;
  return {
    clause: `(LOWER(r.title) LIKE ? OR LOWER(r.body) LIKE ? OR LOWER(p.sku) LIKE ?
      OR LOWER(p.asin) LIKE ? OR LOWER(COALESCE(p.brand, '')) LIKE ?)`,
    params: [`%${value}%`, `%${value}%`, `%${value}%`, `%${value}%`, `%${value}%`]
  };
}

function mapProductReview(row: ProductReviewRow): ProductReview {
  return {
    id: row.id,
    productId: row.product_id,
    reviewDate: row.review_date,
    externalReviewId: emptyToNull(row.external_review_id),
    rating: row.rating,
    title: row.title,
    body: row.body,
    reviewerName: row.reviewer_name,
    variant: row.variant,
    verifiedPurchase: row.verified_purchase === 1,
    helpfulVotes: row.helpful_votes,
    sentiment: mapSentiment(row.sentiment),
    topics: parseJsonArray(row.topics_json),
    dataSource: row.data_source,
    lastSyncedAt: row.last_synced_at,
    syncStatus: mapSyncStatus(row.sync_status),
    syncError: row.sync_error,
    createdAt: row.created_at
  };
}

function resolveFreshness(product: ReviewProductRow, latestReview: ProductReview | undefined): ProductDataFreshness {
  if (latestReview) {
    return {
      dataSource: latestReview.dataSource,
      lastSyncedAt: latestReview.lastSyncedAt,
      syncStatus: latestReview.syncStatus,
      syncError: latestReview.syncError
    };
  }
  return {
    dataSource: product.data_source,
    lastSyncedAt: product.last_synced_at,
    syncStatus: mapSyncStatus(product.sync_status),
    syncError: product.sync_error
  };
}

function mapSentiment(value: string): ReviewSentiment {
  if (value === "positive" || value === "neutral" || value === "negative") return value;
  return "neutral";
}

function mapSyncStatus(value: string): ProductSyncStatus {
  if (value === "pending" || value === "success" || value === "partial" || value === "failed" || value === "manual") {
    return value;
  }
  return "manual";
}

function parseIdList(value: string | null): number[] {
  if (!value) return [];
  return value.split(",")
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item));
}

function parseJsonArray(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function emptyToNull(value: string): string | null {
  return value.trim() ? value : null;
}

export type { ProductReviewRow, ReviewProductRow };
