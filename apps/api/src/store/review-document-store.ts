import { createHash } from "node:crypto";
import type { StoreDatabase } from "./store-database.js";
import {
  normalizeAmazonMarketplaceHost,
  type CompetitorReviewDocument,
  type ReviewDocumentFilter,
  type ReviewDocumentInput,
} from "@amazon-monitor/shared";
import type { Store } from "./types.js";
import { reviewSearchTokens } from "../services/review-search-text.js";
import { buildWhere, insertRowsInBatches, whereEq, whereGte, whereLte, whereMarketplace, clampLimit, clampOffset, nowIso, withTransaction } from "./sql-utils.js";

interface ReviewImportRow {
  input: ReviewDocumentInput;
  marketplace: string;
  asin: string;
  contentHash: string;
  searchText: string;
  importedAt: string;
}

/** Identity columns of the review-document upsert, in conflict-target order. */
function reviewDocumentKey(row: Pick<ReviewImportRow, "marketplace" | "asin"> & { input: ReviewImportRow["input"] }): string {
  return JSON.stringify([
    row.marketplace, row.asin, row.input.documentType, row.input.sourceType, row.input.externalId,
  ]);
}

/**
 * Which of the batch's identities already exist?
 *
 * One statement for the whole batch instead of one per row; the predicate is a
 * chain of equality groups on the unique index columns, so it stays sargable.
 */
function existingReviewDocumentKeys(db: StoreDatabase, orgId: number, batch: readonly ReviewImportRow[]): Set<string> {
  if (batch.length === 0) return new Set();
  const groups = batch.map(() => "(marketplace = ? AND asin = ? AND document_type = ? AND source_type = ? AND external_id = ?)");
  const params = batch.flatMap((row) => [
    row.marketplace, row.asin, row.input.documentType, row.input.sourceType, row.input.externalId,
  ]);
  const rows = db
    .prepare(`SELECT marketplace, asin, document_type, source_type, external_id FROM competitor_review_documents
      WHERE org_id = ? AND (${groups.join(" OR ")})`)
    .all(orgId, ...params) as Array<{
      marketplace: string; asin: string; document_type: string; source_type: string; external_id: string;
    }>;
  return new Set(rows.map((row) => JSON.stringify([
    row.marketplace, row.asin, row.document_type, row.source_type, row.external_id,
  ])));
}

interface ReviewRow {
  id: number; org_id: number; marketplace: string; asin: string; document_type: CompetitorReviewDocument["documentType"];
  external_id: string; rating: number | null; reviewed_at: string; title: string; content: string;
  source_type: CompetitorReviewDocument["sourceType"]; source_reference: string; authorization_reference: string | null;
  imported_at: string; content_hash: string; embedding_model: string | null; embedding_json: string | null;
}
function mapReview(row: ReviewRow): CompetitorReviewDocument {
  return {
    id: row.id, orgId: row.org_id, marketplace: row.marketplace, asin: row.asin, documentType: row.document_type,
    externalId: row.external_id, rating: row.rating, reviewedAt: row.reviewed_at, title: row.title, content: row.content,
    sourceType: row.source_type, sourceReference: row.source_reference, authorizationReference: row.authorization_reference,
    importedAt: row.imported_at, contentHash: row.content_hash,
    embedding: row.embedding_model && row.embedding_json ? { model: row.embedding_model, vector: JSON.parse(row.embedding_json) as number[] } : null,
  };
}
export function reviewDocumentScope(filter: ReviewDocumentFilter) {
  const marketplace = filter.marketplace ? normalizeAmazonMarketplaceHost(filter.marketplace).replace(/^www\./u, "") : undefined;
  return buildWhere(
    whereEq("d.org_id", filter.orgId), whereMarketplace("d.marketplace", marketplace), whereEq("d.source_type", filter.sourceType),
    whereEq("d.document_type", filter.documentType), whereGte("d.reviewed_at", filter.from), whereLte("d.reviewed_at", filter.to),
    whereLte("d.rating", filter.maxRating),
    filter.asins ? filter.asins.length > 0
      ? { clause: `d.asin IN (${filter.asins.map(() => "?").join(",")})`, params: filter.asins.map((asin) => asin.toUpperCase()) }
      : { clause: "0 = 1" } : null,
  );
}

export function createReviewDocumentStore(db: StoreDatabase): Pick<Store,
  "importReviewDocuments" | "listReviewDocuments" | "searchReviewDocuments" | "getReviewDocument" | "getReviewDocumentByIdentity" | "rebuildReviewDocumentIndex"
> {
  return {
    importReviewDocuments(orgId, inputs) {
      let inserted = 0;
      let updated = 0;
      // Batch size for both the existence probe and the upsert. On PostgreSQL
      // every statement is a synchronous round trip through the store facade
      // (~0.4 ms), so importing N documents one row at a time used to cost 2N
      // round trips. Batching turns that into 2 * ceil(N / 100).
      const batchSize = 100;
      withTransaction(db, () => {
        const rows = inputs.map((input) => {
          if (input.sourceType === "authorized_import" && !input.authorizationReference?.trim()) {
            throw new Error("Authorized imports require an authorization reference");
          }
          return {
            input,
            marketplace: normalizeAmazonMarketplaceHost(input.marketplace).replace(/^www\./u, ""),
            asin: input.asin.toUpperCase(),
            contentHash: createHash("sha256")
              .update(JSON.stringify([input.title, input.content, input.reviewedAt, input.rating]))
              .digest("hex"),
            searchText: reviewSearchTokens(`${input.title} ${input.content}`).join(" "),
            importedAt: nowIso(),
          };
        });
        // A repeated identity inside the same call is an update of the row this
        // call just inserted, exactly like the old row-at-a-time loop reported.
        const seenKeys = new Set<string>();
        for (let start = 0; start < rows.length; start += batchSize) {
          const batch = rows.slice(start, start + batchSize);
          const existing = existingReviewDocumentKeys(db, orgId, batch);
          for (const row of batch) {
            const key = reviewDocumentKey(row);
            if (existing.has(key) || seenKeys.has(key)) updated += 1;
            else inserted += 1;
            seenKeys.add(key);
          }
          insertRowsInBatches(
            db,
            `INSERT INTO competitor_review_documents
              (org_id, marketplace, asin, document_type, external_id, rating, reviewed_at, title, content,
               source_type, source_reference, authorization_reference, imported_at, content_hash, embedding_model, embedding_json, search_text)`,
            batch,
            (row) => [
              orgId, row.marketplace, row.asin, row.input.documentType, row.input.externalId, row.input.rating,
              row.input.reviewedAt, row.input.title, row.input.content, row.input.sourceType, row.input.sourceReference,
              row.input.authorizationReference, row.importedAt, row.contentHash,
              row.input.embedding?.model ?? null,
              row.input.embedding ? JSON.stringify(row.input.embedding.vector) : null,
              row.searchText,
            ],
            {
              sql: `ON CONFLICT(org_id, marketplace, asin, document_type, source_type, external_id) DO UPDATE SET
                rating = excluded.rating, reviewed_at = excluded.reviewed_at, title = excluded.title, content = excluded.content,
                source_reference = excluded.source_reference, authorization_reference = excluded.authorization_reference,
                imported_at = excluded.imported_at, content_hash = excluded.content_hash,
                embedding_model = excluded.embedding_model, embedding_json = excluded.embedding_json, search_text = excluded.search_text`,
              key: (row) => reviewDocumentKey(row),
            },
          );
        }
      });
      return { inserted, updated };
    },
    listReviewDocuments(filter) {
      const { sql, params } = reviewDocumentScope(filter);
      const rows = db.prepare(`SELECT d.* FROM competitor_review_documents d ${sql} ORDER BY d.reviewed_at DESC, d.id DESC LIMIT ? OFFSET ?`)
        .all(...params, clampLimit(filter.limit ?? 100, 1000), clampOffset(filter.offset)) as unknown as ReviewRow[];
      return rows.map(mapReview);
    },
    searchReviewDocuments(filter, query) {
      const tokens = reviewSearchTokens(query).slice(0, 24);
      if (tokens.length === 0) return [];
      const criteria = reviewDocumentScope(filter);
      if (db.dialect === "postgres") {
        const document = "to_tsvector('simple', d.title || ' ' || d.content || ' ' || d.search_text)";
        const ranking = `setweight(to_tsvector('simple', d.title), 'A')
          || to_tsvector('simple', d.content || ' ' || d.search_text)`;
        const terms = tokens.map((token) => `"${token.replaceAll('"', "")}"`).join(" OR ");
        const scope = criteria.sql ? `WHERE query.terms @@ ${document} AND (${criteria.sql.slice(6)})` : `WHERE query.terms @@ ${document}`;
        const rows = db.prepare(`SELECT d.*, -ts_rank(ARRAY[0.5, 0.5, 0.5, 1]::real[], ${ranking}, query.terms) AS score
          FROM competitor_review_documents d
          CROSS JOIN (SELECT websearch_to_tsquery('simple', ?) AS terms) query
          ${scope} ORDER BY score ASC, d.id ASC LIMIT ? OFFSET ?`)
          .all(terms, ...criteria.params, clampLimit(filter.limit ?? 20, 1000), clampOffset(filter.offset)) as unknown as Array<ReviewRow & { score: number }>;
        return rows.map((row) => ({ document: mapReview(row), score: row.score }));
      }
      const { sql, params } = buildWhere({ clause: "competitor_review_fts MATCH ?", param: tokens.map((token) => `"${token.replaceAll('"', '""')}"`).join(" OR ") },
        { clause: criteria.sql.replace(/^WHERE /u, ""), params: criteria.params });
      const rows = db.prepare(`SELECT d.*, bm25(competitor_review_fts, 2.0, 1.0) AS score
        FROM competitor_review_fts JOIN competitor_review_documents d ON d.id = competitor_review_fts.rowid
        ${sql} ORDER BY score ASC, d.id ASC LIMIT ? OFFSET ?`)
        .all(...params, clampLimit(filter.limit ?? 20, 1000), clampOffset(filter.offset)) as unknown as Array<ReviewRow & { score: number }>;
      return rows.map((row) => ({ document: mapReview(row), score: row.score }));
    },
    getReviewDocument(id, orgId) {
      const row = db.prepare("SELECT * FROM competitor_review_documents WHERE id = ? AND org_id = ?").get(id, orgId) as unknown as ReviewRow | undefined;
      return row ? mapReview(row) : null;
    },
    getReviewDocumentByIdentity(orgId, input) {
      const row = db.prepare(`SELECT * FROM competitor_review_documents WHERE org_id = ? AND marketplace = ? AND asin = ?
        AND document_type = ? AND source_type = ? AND external_id = ?`)
        .get(orgId, input.marketplace, input.asin, input.documentType, input.sourceType, input.externalId) as unknown as ReviewRow | undefined;
      return row ? mapReview(row) : null;
    },
    rebuildReviewDocumentIndex() {
      if (db.dialect === "postgres") db.exec("REINDEX INDEX idx_review_documents_search");
      else db.prepare("INSERT INTO competitor_review_fts(competitor_review_fts) VALUES (?)").run("rebuild");
    },
  };
}
