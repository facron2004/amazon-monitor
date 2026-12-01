import type { DatabaseSync } from "node:sqlite";
import type {
  CompetitorReviewSample,
  CompetitorReviewSyncState,
  ProductSyncStatus,
  UpsertCompetitorReviewSampleInput,
  UpsertCompetitorReviewSyncStateInput
} from "@amazon-monitor/shared";
import { buildWhere, clampLimit, clampOffset, nowIso, whereEq, whereGte, whereIn, whereLte, withTransaction } from "./sql-utils.js";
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
  | "replaceCompetitorReviewSamples"
  | "listCompetitorReviewSamples"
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

export function createCompetitorVocStore(db: DatabaseSync): CompetitorVocStoreMethods {
  return {
    replaceCompetitorReviewSamples(input) {
      const orgId = input.orgId ?? 1;
      const now = nowIso();
      const statement = db.prepare(
        `INSERT INTO amazon_competitor_review_sample
         (org_id, marketplace, asin, snapshot_date, review_date, external_review_id, rating, title, body,
          reviewer_name, variant, verified_purchase, helpful_votes, data_source, last_synced_at, sync_status, sync_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      withTransaction(db, () => {
        db.prepare(
          `DELETE FROM amazon_competitor_review_sample
           WHERE org_id = ? AND marketplace = ? AND asin = ? AND snapshot_date = ?`
        ).run(orgId, input.marketplace, input.asin, input.snapshotDate);
        for (const sample of input.samples) {
          statement.run(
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
          );
        }
      });
      return this.listCompetitorReviewSamples({
        orgId,
        asin: input.asin,
        date: input.snapshotDate,
        limit: input.samples.length || 1
      });
    },

    listCompetitorReviewSamples(filter = {}) {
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
        : (offset > 0 ? `LIMIT -1 OFFSET ${offset}` : "");
      const rows = db
        .prepare(
          `SELECT * FROM amazon_competitor_review_sample ${where}
           ORDER BY review_date DESC, id DESC ${pagination}`
        )
        .all(...params) as unknown as CompetitorReviewSampleRow[];
      return rows.map(mapSample);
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
      const previous = this.getCompetitorReviewSyncState(orgId, input.marketplace, input.asin);
      db.prepare(
        `INSERT INTO amazon_competitor_review_sync
         (org_id, marketplace, asin, last_attempt_at, last_success_at, review_count, sync_status, sync_error, blocked_until, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(org_id, marketplace, asin) DO UPDATE SET
          last_attempt_at = COALESCE(excluded.last_attempt_at, amazon_competitor_review_sync.last_attempt_at),
          last_success_at = COALESCE(excluded.last_success_at, amazon_competitor_review_sync.last_success_at),
          review_count = excluded.review_count,
          sync_status = excluded.sync_status,
          sync_error = excluded.sync_error,
          blocked_until = excluded.blocked_until,
          updated_at = excluded.updated_at`
      ).run(
        orgId,
        input.marketplace,
        input.asin,
        input.lastAttemptAt ?? previous?.lastAttemptAt ?? null,
        input.lastSuccessAt ?? previous?.lastSuccessAt ?? null,
        input.reviewCount ?? previous?.reviewCount ?? 0,
        input.syncStatus ?? previous?.syncStatus ?? "success",
        input.syncError ?? previous?.syncError ?? null,
        input.blockedUntil ?? null,
        nowIso()
      );
      return this.getCompetitorReviewSyncState(orgId, input.marketplace, input.asin)!;
    }
  };
}
