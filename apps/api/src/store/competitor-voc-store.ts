import type { StoreDatabase } from "./store-database.js";
import type {
  CompetitorReviewSample,
  CompetitorReviewSyncState,
  ProductSyncStatus,
  UpsertCompetitorReviewSampleInput,
  UpsertCompetitorReviewSyncStateInput
} from "@amazon-monitor/shared";
import { buildWhere, clampLimit, clampOffset, insertRowsInBatches, nowIso, whereEq, whereGte, whereIn, whereLte, withTransaction } from "./sql-utils.js";
import type { Store } from "./types.js";

interface CompetitorReviewSampleRow {
  id: number;
  org_id: number;
  marketplace: string;
  asin: string;
  snapshot_date: string;
  review_date: string;
  external_review_id: string | null;
  rating: number;
  title: string;
  body: string;
  reviewer_name: string | null;
  variant: string | null;
  verified_purchase: number;
  helpful_votes: number | null;
  data_source: string;
  last_synced_at: string | null;
  sync_status: ProductSyncStatus;
  sync_error: string | null;
  created_at: string;
}

interface CompetitorReviewSyncRow {
  org_id: number;
  marketplace: string;
  asin: string;
  last_attempt_at: string | null;
  last_success_at: string | null;
  review_count: number;
  sync_status: ProductSyncStatus;
  sync_error: string | null;
  blocked_until: string | null;
}

type CompetitorVocStoreMethods = Pick<
  Store,
  | "writeCompetitorReviewSamples"
  | "replaceCompetitorReviewSamples"
  | "listCompetitorReviewSamples"
  | "listCompetitorReviewThemeSamples"
  | "getCompetitorReviewSyncState"
  | "upsertCompetitorReviewSyncState"
>;

function mapSample(row: CompetitorReviewSampleRow): CompetitorReviewSample {
  return {
    id: row.id,
    orgId: row.org_id,
    marketplace: row.marketplace,
    asin: row.asin,
    snapshotDate: row.snapshot_date,
    reviewDate: row.review_date,
    externalReviewId: row.external_review_id,
    rating: row.rating,
    title: row.title,
    body: row.body,
    reviewerName: row.reviewer_name,
    variant: row.variant,
    verifiedPurchase: Boolean(row.verified_purchase),
    helpfulVotes: row.helpful_votes,
    dataSource: row.data_source,
    lastSyncedAt: row.last_synced_at,
    syncStatus: row.sync_status,
    syncError: row.sync_error,
    createdAt: row.created_at
  };
}

function mapSyncState(row: CompetitorReviewSyncRow): CompetitorReviewSyncState {
  return {
    orgId: row.org_id,
    marketplace: row.marketplace,
    asin: row.asin,
    lastAttemptAt: row.last_attempt_at,
    lastSuccessAt: row.last_success_at,
    reviewCount: row.review_count,
    syncStatus: row.sync_status,
    syncError: row.sync_error,
    blockedUntil: row.blocked_until
  };
}

function listSampleRows(
  db: StoreDatabase,
  filter: NonNullable<Parameters<Store["listCompetitorReviewSamples"]>[0]>,
  columns: "*" | "asin, title, body, rating"
) {
  const { sql: where, params } = buildWhere(
    whereEq("org_id", filter.orgId),
    whereEq("asin", filter.asin),
    whereIn("asin", filter.asins),
    whereEq("marketplace", filter.marketplace),
    whereEq("snapshot_date", filter.date),
    whereGte("review_date", filter.startDate),
    whereLte("review_date", filter.endDate)
  );
  const limit = clampLimit(filter.limit);
  const offset = clampOffset(filter.offset);
  const pagination = limit > 0
    ? (offset > 0 ? `LIMIT ${limit} OFFSET ${offset}` : `LIMIT ${limit}`)
    : (offset > 0 ? `LIMIT 9223372036854775807 OFFSET ${offset}` : "");
  return db.prepare(
    `SELECT ${columns} FROM amazon_competitor_review_sample ${where}
     ORDER BY review_date DESC, id DESC ${pagination}`
  ).all(...params);
}

export function createCompetitorVocStore(db: StoreDatabase): CompetitorVocStoreMethods {
  return {
    writeCompetitorReviewSamples(input) {
      const orgId = input.orgId ?? 1;
      const now = nowIso();
      withTransaction(db, () => {
        db.prepare(
          `DELETE FROM amazon_competitor_review_sample
           WHERE org_id = ? AND marketplace = ? AND asin = ? AND snapshot_date = ?`
        ).run(orgId, input.marketplace, input.asin, input.snapshotDate);
        insertRowsInBatches(db,
          `INSERT INTO amazon_competitor_review_sample
           (org_id, marketplace, asin, snapshot_date, review_date, external_review_id, rating, title, body,
            reviewer_name, variant, verified_purchase, helpful_votes, data_source, last_synced_at, sync_status, sync_error)`,
          input.samples,
          (sample) => [
            orgId,
            input.marketplace,
            input.asin,
            input.snapshotDate,
            sample.reviewDate,
            sample.externalReviewId ?? null,
            sample.rating,
            sample.title,
            sample.body,
            sample.reviewerName ?? null,
            sample.variant ?? null,
            sample.verifiedPurchase ? 1 : 0,
            sample.helpfulVotes ?? null,
            sample.dataSource?.trim() || "amazon_playwright",
            sample.lastSyncedAt ?? now,
            sample.syncStatus ?? "success",
            sample.syncError ?? null
          ]);
      });
    },

    replaceCompetitorReviewSamples(input) {
      this.writeCompetitorReviewSamples(input);
      return this.listCompetitorReviewSamples({
        orgId: input.orgId ?? 1,
        asin: input.asin,
        date: input.snapshotDate,
        limit: input.samples.length || 1
      });
    },

    listCompetitorReviewSamples(filter = {}) {
      const rows = listSampleRows(db, filter, "*") as unknown as CompetitorReviewSampleRow[];
      return rows.map(mapSample);
    },

    listCompetitorReviewThemeSamples(orgId, asins, startDate, limit) {
      if (asins.length === 0) return [];
      return listSampleRows(db, { orgId, asins, startDate, limit }, "asin, title, body, rating") as unknown as
        Array<Pick<CompetitorReviewSample, "asin" | "title" | "body" | "rating">>;
    },

    getCompetitorReviewSyncState(orgId, marketplace, asin) {
      const row = db
        .prepare(
          `SELECT * FROM amazon_competitor_review_sync
           WHERE org_id = ? AND marketplace = ? AND asin = ?`
        )
        .get(orgId, marketplace, asin) as CompetitorReviewSyncRow | undefined;
      return row ? mapSyncState(row) : null;
    },

    upsertCompetitorReviewSyncState(input) {
      const orgId = input.orgId ?? 1;
      const reviewCount = input.reviewCount ?? null;
      const syncStatus = input.syncStatus ?? null;
      const row = db.prepare(
        `INSERT INTO amazon_competitor_review_sync
         (org_id, marketplace, asin, last_attempt_at, last_success_at, review_count, sync_status, sync_error, blocked_until, updated_at)
         VALUES (?, ?, ?, ?, ?, COALESCE(?, CAST(0 AS BIGINT)), COALESCE(?, 'success'), ?, ?, ?)
         ON CONFLICT(org_id, marketplace, asin) DO UPDATE SET
          last_attempt_at = COALESCE(excluded.last_attempt_at, amazon_competitor_review_sync.last_attempt_at),
          last_success_at = COALESCE(excluded.last_success_at, amazon_competitor_review_sync.last_success_at),
          review_count = COALESCE(?, amazon_competitor_review_sync.review_count),
          sync_status = COALESCE(?, amazon_competitor_review_sync.sync_status),
          sync_error = COALESCE(excluded.sync_error, amazon_competitor_review_sync.sync_error),
          blocked_until = excluded.blocked_until,
          updated_at = excluded.updated_at
         RETURNING *`
      ).get(
        orgId,
        input.marketplace,
        input.asin,
        input.lastAttemptAt ?? null,
        input.lastSuccessAt ?? null,
        reviewCount,
        syncStatus,
        input.syncError ?? null,
        input.blockedUntil ?? null,
        nowIso(),
        reviewCount,
        syncStatus
      ) as unknown as CompetitorReviewSyncRow;
      return mapSyncState(row);
    }
  };
}
