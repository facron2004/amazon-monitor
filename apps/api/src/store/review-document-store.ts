import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { normalizeAmazonMarketplaceHost, type CompetitorReviewDocument, type ReviewDocumentFilter } from "@amazon-monitor/shared";
import type { Store } from "./types.js";
import { reviewSearchTokens } from "../services/review-search-text.js";
import { buildWhere, whereEq, whereGte, whereLte, whereMarketplace, clampLimit, clampOffset, nowIso, withTransaction } from "./sql-utils.js";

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

export function createReviewDocumentStore(db: DatabaseSync): Pick<Store,
  "importReviewDocuments" | "listReviewDocuments" | "searchReviewDocuments" | "getReviewDocument" | "getReviewDocumentByIdentity" | "rebuildReviewDocumentIndex"
> {
  return {
    importReviewDocuments(orgId, inputs) {
      let inserted = 0;
      let updated = 0;
      withTransaction(db, () => {
        for (const input of inputs) {
          if (input.sourceType === "authorized_import" && !input.authorizationReference?.trim()) {
            throw new Error("Authorized imports require an authorization reference");
          }
          const marketplace = normalizeAmazonMarketplaceHost(input.marketplace).replace(/^www\./u, "");
          const asin = input.asin.toUpperCase();
          const existing = db.prepare(`SELECT id FROM competitor_review_documents
            WHERE org_id = ? AND marketplace = ? AND asin = ? AND document_type = ? AND source_type = ? AND external_id = ?`)
            .get(orgId, marketplace, asin, input.documentType, input.sourceType, input.externalId);
          const hash = createHash("sha256").update(JSON.stringify([input.title, input.content, input.reviewedAt, input.rating])).digest("hex");
          db.prepare(`INSERT INTO competitor_review_documents
            (org_id, marketplace, asin, document_type, external_id, rating, reviewed_at, title, content,
             source_type, source_reference, authorization_reference, imported_at, content_hash, embedding_model, embedding_json, search_text)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(org_id, marketplace, asin, document_type, source_type, external_id) DO UPDATE SET
              rating = excluded.rating, reviewed_at = excluded.reviewed_at, title = excluded.title, content = excluded.content,
              source_reference = excluded.source_reference, authorization_reference = excluded.authorization_reference,
              imported_at = excluded.imported_at, content_hash = excluded.content_hash,
              embedding_model = excluded.embedding_model, embedding_json = excluded.embedding_json, search_text = excluded.search_text`)
            .run(orgId, marketplace, asin, input.documentType, input.externalId, input.rating, input.reviewedAt, input.title, input.content,
              input.sourceType, input.sourceReference, input.authorizationReference, nowIso(), hash,
              input.embedding?.model ?? null, input.embedding ? JSON.stringify(input.embedding.vector) : null,
              reviewSearchTokens(`${input.title} ${input.content}`).join(" "));
          if (existing) updated += 1;
          else inserted += 1;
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
      db.prepare("INSERT INTO competitor_review_fts(competitor_review_fts) VALUES (?)").run("rebuild");
    },
  };
}
