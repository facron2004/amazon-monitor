import type { StoreDatabase } from "./store-database.js";
import type { ReviewEmbeddingCall, ReviewEmbeddingCandidate, ReviewEmbeddingIndexRow, ReviewEmbeddingIndexState } from "@amazon-monitor/shared";
import type { Store } from "./types.js";
import { createReviewDocumentStore, reviewDocumentScope } from "./review-document-store.js";
import { chunkReviewDocument, reviewDocumentText, reviewEmbeddingInputHash } from "../services/review-chunking.js";
import { buildWhere, insertRowsInBatches, whereEq, clampLimit, clampOffset, nowIso, withTransaction } from "./sql-utils.js";

type EmbeddingMethods = Pick<Store, keyof import("./types.js").ReviewEmbeddingStore>;
function validVector(vector: unknown, dimension: number): vector is number[] {
  return Array.isArray(vector) && vector.length === dimension && vector.every((value: unknown) => typeof value === "number" && Number.isFinite(value))
    && vector.some((value) => value !== 0);
}

/**
 * Vectors for every chunk of an index, fetched in one statement.
 *
 * Pairing `(id, input_hash)` per chunk keeps the exact semantics of the
 * per-chunk lookup this replaces, but one round trip instead of N — the
 * PostgreSQL facade charges ~0.2 ms per statement.
 */
function readyChunkVectors(
  db: StoreDatabase,
  orgId: number,
  sourceType: string,
  profile: { provider_id: string; model: string; dimension: number },
  chunks: ReadonlyArray<{ cacheId: number; inputHash: string }>,
): Map<number, unknown> {
  if (chunks.length === 0) return new Map();
  const groups = chunks.map(() => "(id = ? AND input_hash = ?)");
  const params = chunks.flatMap((chunk) => [chunk.cacheId, chunk.inputHash]);
  const rows = db
    .prepare(`SELECT id, vector_json FROM review_embedding_cache
      WHERE org_id = ? AND source_type = ? AND provider_id = ? AND model = ? AND dimension = ? AND status = 'ready'
        AND (${groups.join(" OR ")})`)
    .all(orgId, sourceType, profile.provider_id, profile.model, profile.dimension, ...params) as Array<{ id: number; vector_json: string }>;
  const vectors = new Map<number, unknown>();
  for (const row of rows) {
    try {
      vectors.set(row.id, JSON.parse(row.vector_json) as unknown);
    } catch {
      // A corrupt row is treated exactly like a missing one by the caller.
    }
  }
  return vectors;
}
const callColumns = `id, org_id AS orgId, source_type AS sourceType, provider_id AS providerId, model, dimension, purpose,
  input_count AS inputCount, attempt, status, input_tokens AS inputTokens, total_tokens AS totalTokens,
  usd_per_million_input_tokens AS usdPerMillionInputTokens, estimated_cost_usd AS estimatedCostUsd,
  error_code AS errorCode, started_at AS startedAt, completed_at AS completedAt`;

export function createReviewEmbeddingStore(db: StoreDatabase): EmbeddingMethods {
  const documents = createReviewDocumentStore(db);
  return {
    claimReviewEmbeddingCache(key, token, expiresAt) {
      let result!: ReturnType<EmbeddingMethods["claimReviewEmbeddingCache"]>;
      withTransaction(db, () => {
        const now = nowIso();
        const inserted = db.prepare(`INSERT INTO review_embedding_cache
          (org_id, source_type, provider_id, model, dimension, input_hash, status, lease_token, lease_expires_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'processing', ?, ?, ?) ON CONFLICT DO NOTHING`)
          .run(key.orgId, key.sourceType, key.providerId, key.model, key.dimension, key.inputHash, token, expiresAt, now);
        const row = db.prepare(`SELECT id, status, vector_json, lease_expires_at FROM review_embedding_cache
          WHERE org_id = ? AND source_type = ? AND provider_id = ? AND model = ? AND dimension = ? AND input_hash = ?`)
          .get(key.orgId, key.sourceType, key.providerId, key.model, key.dimension, key.inputHash) as {
            id: number; status: string; vector_json: string | null; lease_expires_at: string | null;
          };
        if (row.status === "ready" && row.vector_json) {
          let vector: unknown;
          try { vector = JSON.parse(row.vector_json) as unknown; } catch { vector = null; }
          if (validVector(vector, key.dimension)) { result = { id: row.id, state: "ready", vector }; return; }
        }
        if (!inserted.changes && row.status === "processing" && row.lease_expires_at && row.lease_expires_at > now) {
          result = { id: row.id, state: "busy", vector: null }; return;
        }
        db.prepare(`UPDATE review_embedding_cache SET status = 'processing', vector_json = NULL, lease_token = ?, lease_expires_at = ?, error_code = NULL, updated_at = ?
          WHERE id = ? AND org_id = ?`).run(token, expiresAt, now, row.id, key.orgId);
        result = { id: row.id, state: "claimed", vector: null };
      });
      return result;
    },
    completeReviewEmbeddingCache(orgId, id, token, vector) {
      const row = db.prepare("SELECT dimension FROM review_embedding_cache WHERE id = ? AND org_id = ? AND lease_token = ? AND status = 'processing'")
        .get(id, orgId, token) as { dimension: number } | undefined;
      if (!row) return false;
      if (!validVector(vector, row.dimension)) throw new Error("Invalid embedding vector");
      return db.prepare(`UPDATE review_embedding_cache SET status = 'ready', vector_json = ?, lease_token = NULL, lease_expires_at = NULL, error_code = NULL, updated_at = ?
        WHERE id = ? AND org_id = ? AND lease_token = ? AND status = 'processing'`).run(JSON.stringify(vector), nowIso(), id, orgId, token).changes === 1;
    },
    failReviewEmbeddingCache(orgId, id, token, errorCode) {
      db.prepare(`UPDATE review_embedding_cache SET status = 'failed', error_code = ?, lease_token = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND org_id = ? AND lease_token = ? AND status = 'processing'`).run(errorCode, nowIso(), id, orgId, token);
    },
    prepareReviewEmbeddingIndex(orgId, documentId, contentHash, profile) {
      let result!: { id: number; indexed: boolean };
      withTransaction(db, () => {
        const doc = documents.getReviewDocument(documentId, orgId);
        if (!doc || doc.contentHash !== contentHash) throw Object.assign(new Error("Review changed before indexing"), { code: "document_changed" });
        if (doc.sourceType === "authorized_import" && !doc.authorizationReference?.trim()) throw Object.assign(new Error("Authorization record missing"), { code: "authorization_missing" });
        const now = nowIso();
        db.prepare(`INSERT INTO review_embedding_indexes
          (org_id, document_id, document_content_hash, provider_id, model, dimension, schema_version, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'processing', ?, ?) ON CONFLICT DO NOTHING`)
          .run(orgId, documentId, contentHash, profile.providerId, profile.model, profile.dimension, profile.schemaVersion, now, now);
        const row = db.prepare(`SELECT id, status FROM review_embedding_indexes WHERE org_id = ? AND document_id = ? AND document_content_hash = ?
          AND provider_id = ? AND model = ? AND dimension = ? AND schema_version = ?`)
          .get(orgId, documentId, contentHash, profile.providerId, profile.model, profile.dimension, profile.schemaVersion) as { id: number; status: string };
        if (row.status !== "indexed") db.prepare("UPDATE review_embedding_indexes SET status = 'processing', error_code = NULL, updated_at = ? WHERE id = ? AND org_id = ? AND status <> 'indexed'")
          .run(now, row.id, orgId);
        result = { id: row.id, indexed: row.status === "indexed" };
      });
      return result;
    },
    publishReviewEmbeddingIndex(orgId, id, chunks) {
      let published = false;
      withTransaction(db, () => {
        const index = db.prepare(`SELECT document_id, document_content_hash, provider_id, model, dimension, status FROM review_embedding_indexes WHERE id = ? AND org_id = ?`)
          .get(id, orgId) as { document_id: number; document_content_hash: string; provider_id: string; model: string; dimension: number; status: string } | undefined;
        if (!index) return;
        const doc = documents.getReviewDocument(index.document_id, orgId);
        if (!doc || doc.contentHash !== index.document_content_hash || doc.sourceType === "authorized_import" && !doc.authorizationReference?.trim()) return;
        if (index.status === "indexed") { published = true; return; }
        const text = reviewDocumentText(doc);
        const expected = chunkReviewDocument(doc);
        if (!chunks.length || chunks.length !== expected.length) throw new Error("Cannot publish an incomplete embedding index");
        let end = 0;
        // Offsets and hashes are pure validation — no database work.
        for (const [position, chunk] of chunks.entries()) {
          if (chunk.chunkIndex !== position || chunk.startOffset < end || chunk.endOffset <= chunk.startOffset || chunk.endOffset > text.length
            || chunk.startOffset !== expected[position]!.startOffset || chunk.endOffset !== expected[position]!.endOffset
            || reviewEmbeddingInputHash(text.slice(chunk.startOffset, chunk.endOffset)) !== chunk.inputHash) throw new Error("Invalid original-text chunk offsets");
          end = chunk.endOffset;
        }
        // One round trip for every chunk's cached vector instead of one per chunk.
        const readyVectors = readyChunkVectors(db, orgId, doc.sourceType, index, chunks);
        for (const chunk of chunks) {
          const vector = readyVectors.get(chunk.cacheId);
          if (!vector || !validVector(vector, index.dimension)) throw new Error("Chunk embedding is not ready for this profile");
        }
        db.prepare("DELETE FROM review_embedding_chunks WHERE index_id = ? AND org_id = ?").run(id, orgId);
        insertRowsInBatches(
          db,
          `INSERT INTO review_embedding_chunks(org_id, index_id, chunk_index, start_offset, end_offset, input_hash, cache_id)`,
          chunks,
          (chunk) => [orgId, id, chunk.chunkIndex, chunk.startOffset, chunk.endOffset, chunk.inputHash, chunk.cacheId],
        );
        db.prepare("UPDATE review_embedding_indexes SET status = 'indexed', chunk_count = ?, error_code = NULL, updated_at = ? WHERE id = ? AND org_id = ?")
          .run(chunks.length, nowIso(), id, orgId);
        published = true;
      });
      return published;
    },
    failReviewEmbeddingIndex(orgId, id, errorCode) {
      db.prepare("UPDATE review_embedding_indexes SET status = 'failed', error_code = ?, updated_at = ? WHERE id = ? AND org_id = ? AND status <> 'indexed'")
        .run(errorCode, nowIso(), id, orgId);
    },
    getReviewEmbeddingIndexStatus(filter, profile) {
      const criteria = reviewDocumentScope(filter);
      const cte = `WITH profile(providerId, model, dimension, schemaVersion) AS (VALUES (?, ?, CAST(? AS bigint), CAST(? AS text))), states AS (
        SELECT d.id AS documentId, d.content_hash AS documentContentHash, d.marketplace, d.asin, d.document_type AS documentType,
          d.reviewed_at AS reviewedAt, d.source_type AS sourceType,
          CASE WHEN d.source_type = 'authorized_import' AND NULLIF(TRIM(d.authorization_reference), '') IS NULL THEN 'blocked'
            WHEN i.id IS NOT NULL THEN i.status
            WHEN EXISTS(SELECT 1 FROM review_embedding_indexes old WHERE old.org_id = d.org_id AND old.document_id = d.id
              AND old.provider_id = p.providerId AND old.model = p.model AND old.dimension = p.dimension AND old.schema_version = p.schemaVersion) THEN 'stale'
            ELSE 'missing' END AS state,
          COALESCE(i.chunk_count, 0) AS chunkCount, i.error_code AS errorCode, i.updated_at AS updatedAt
        FROM competitor_review_documents d CROSS JOIN profile p LEFT JOIN review_embedding_indexes i
          ON i.org_id = d.org_id AND i.document_id = d.id AND i.document_content_hash = d.content_hash
          AND i.provider_id = p.providerId AND i.model = p.model AND i.dimension = p.dimension AND i.schema_version = p.schemaVersion
        ${criteria.sql})`;
      const params = [profile.providerId, profile.model, profile.dimension, profile.schemaVersion, ...criteria.params];
      const rows = db.prepare(`${cte} SELECT * FROM states ORDER BY reviewedAt DESC, documentId DESC LIMIT ? OFFSET ?`)
        .all(...params, clampLimit(filter.limit ?? 25, 100), clampOffset(filter.offset)) as unknown as ReviewEmbeddingIndexRow[];
      const totals: Record<ReviewEmbeddingIndexState, number> = { missing: 0, stale: 0, processing: 0, indexed: 0, failed: 0, blocked: 0 };
      for (const row of db.prepare(`${cte} SELECT state, COUNT(*) AS count FROM states GROUP BY state`).all(...params) as unknown as Array<{ state: ReviewEmbeddingIndexState; count: number }>) totals[row.state] = row.count;
      return { documents: rows, totals, totalDocuments: Object.values(totals).reduce((sum, count) => sum + count, 0) };
    },
    listReviewEmbeddingCandidates(filter, profile) {
      const scope = reviewDocumentScope(filter);
      const criteria = buildWhere({ clause: scope.sql.replace(/^WHERE /u, ""), params: scope.params },
        whereEq("i.provider_id", profile.providerId), whereEq("i.model", profile.model), whereEq("i.dimension", profile.dimension), whereEq("i.schema_version", profile.schemaVersion),
        { clause: "i.status = 'indexed' AND c.status = 'ready' AND (d.source_type <> 'authorized_import' OR NULLIF(TRIM(d.authorization_reference), '') IS NOT NULL)" });
      const rows = db.prepare(`SELECT ch.id, ch.index_id AS indexId, ch.chunk_index AS chunkIndex, ch.start_offset AS startOffset, ch.end_offset AS endOffset,
        ch.input_hash AS inputHash, ch.cache_id AS cacheId, d.id AS documentId, d.content_hash AS documentContentHash, c.vector_json AS vectorJson
        FROM review_embedding_chunks ch JOIN review_embedding_indexes i ON i.id = ch.index_id AND i.org_id = ch.org_id
        JOIN competitor_review_documents d ON d.id = i.document_id AND d.org_id = i.org_id AND d.content_hash = i.document_content_hash
        JOIN review_embedding_cache c ON c.id = ch.cache_id AND c.org_id = i.org_id AND c.source_type = d.source_type
          AND c.provider_id = i.provider_id AND c.model = i.model AND c.dimension = i.dimension AND c.input_hash = ch.input_hash
        ${criteria.sql} ORDER BY d.reviewed_at DESC, d.id DESC, ch.chunk_index ASC LIMIT ? OFFSET ?`)
        .all(...criteria.params, clampLimit(filter.limit ?? 1000, 1000), clampOffset(filter.offset)) as unknown as Array<Omit<ReviewEmbeddingCandidate, "vector"> & { vectorJson: string }>;
      return rows.map(({ vectorJson, ...row }) => ({ ...row, vector: JSON.parse(vectorJson) as number[] }));
    },
    startReviewEmbeddingCall(input) {
      db.prepare(`INSERT INTO review_embedding_calls(id, org_id, source_type, provider_id, model, dimension, purpose, input_count, attempt,
        status, usd_per_million_input_tokens, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'started', ?, ?)`)
        .run(input.id, input.orgId, input.sourceType, input.providerId, input.model, input.dimension, input.purpose, input.inputCount, input.attempt, input.usdPerMillionInputTokens, input.startedAt);
    },
    finishReviewEmbeddingCall(orgId, id, input) {
      db.prepare(`UPDATE review_embedding_calls SET status = ?, input_tokens = ?, total_tokens = ?, estimated_cost_usd = ?, error_code = ?, completed_at = ?
        WHERE id = ? AND org_id = ? AND status = 'started'`)
        .run(input.status, input.inputTokens, input.totalTokens, input.estimatedCostUsd, input.errorCode, input.completedAt, id, orgId);
    },
    listReviewEmbeddingCalls(filter) {
      const criteria = buildWhere(whereEq("org_id", filter.orgId), whereEq("source_type", filter.sourceType), whereEq("provider_id", filter.providerId), whereEq("model", filter.model), whereEq("dimension", filter.dimension));
      return db.prepare(`SELECT ${callColumns} FROM review_embedding_calls ${criteria.sql} ORDER BY started_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all(...criteria.params, clampLimit(filter.limit ?? 50, 1000), clampOffset(filter.offset)) as unknown as ReviewEmbeddingCall[];
    },
    listReviewEmbeddingCallsByIds(orgId, ids) {
      const uniqueIds = [...new Set(ids.filter((id) => id.trim().length > 0))].slice(0, 1000);
      if (uniqueIds.length === 0) return [];
      const criteria = buildWhere(
        whereEq("org_id", orgId),
        { clause: `id IN (${uniqueIds.map(() => "?").join(",")})`, params: uniqueIds },
      );
      return db.prepare(`SELECT ${callColumns} FROM review_embedding_calls ${criteria.sql} ORDER BY started_at ASC, id ASC LIMIT ? OFFSET ?`)
        .all(...criteria.params, clampLimit(uniqueIds.length, 1000), clampOffset(0)) as unknown as ReviewEmbeddingCall[];
    },
  };
}
