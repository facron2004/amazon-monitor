import type { CompetitorReviewDocument, ReviewIndexScope } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { chunkReviewDocument, type ReviewTextChunk } from "./review-chunking.js";
import { getReviewEmbeddingService, type ReviewEmbeddingService } from "./review-embedding-service.js";

function safeCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error && error.code === "qa_pair_too_long") return "qa_pair_too_long";
  return "index_storage_or_document_error";
}
export class ReviewIndexingService {
  constructor(private readonly store: Store, private readonly embedding: ReviewEmbeddingService) {}

  async indexDocuments(orgId: number, sourceType: CompetitorReviewDocument["sourceType"], documents: CompetitorReviewDocument[]): Promise<void> {
    const plans: Array<{ document: CompetitorReviewDocument; id: number; chunks: ReviewTextChunk[] }> = [];
    for (const document of new Map(documents.map((doc) => [doc.id, doc])).values()) {
      if (document.orgId !== orgId || document.sourceType !== sourceType || document.sourceType === "authorized_import" && !document.authorizationReference?.trim()) continue;
      let id: number | undefined;
      try {
        const prepared = this.store.prepareReviewEmbeddingIndex(orgId, document.id, document.contentHash, this.embedding.profile);
        id = prepared.id;
        if (!prepared.indexed) plans.push({ document, id, chunks: chunkReviewDocument(document) });
      } catch (error) { if (id !== undefined) this.store.failReviewEmbeddingIndex(orgId, id, safeCode(error)); }
    }
    if (!plans.length) return;
    try {
      const embedded = await this.embedding.embed(orgId, sourceType, "document", plans.flatMap((plan) => plan.chunks.map((chunk) => chunk.text)));
      for (const plan of plans) {
        const chunks = plan.chunks.map((chunk) => ({ ...chunk, cacheId: embedded.values.get(chunk.inputHash)?.cacheId ?? 0 }));
        const failed = plan.chunks.map((chunk) => embedded.values.get(chunk.inputHash)).find((value) => !value?.vector);
        if (failed || plan.chunks.some((chunk) => !embedded.values.get(chunk.inputHash)?.vector)) {
          this.store.failReviewEmbeddingIndex(orgId, plan.id, failed?.errorCode ?? "embedding_unavailable"); continue;
        }
        try {
          if (!this.store.publishReviewEmbeddingIndex(orgId, plan.id, chunks)) this.store.failReviewEmbeddingIndex(orgId, plan.id, "document_changed");
        } catch { this.store.failReviewEmbeddingIndex(orgId, plan.id, "index_publish_failed"); }
      }
    } catch { for (const plan of plans) this.store.failReviewEmbeddingIndex(orgId, plan.id, "index_interrupted"); }
  }
}

const running = new WeakMap<Store, Set<Promise<void>>>();
export function startReviewIndexing(store: Store, scope: ReviewIndexScope | { orgId: number; sourceType: CompetitorReviewDocument["sourceType"]; documents: CompetitorReviewDocument[] }) {
  const { service } = getReviewEmbeddingService(store);
  if (!service) throw Object.assign(new Error("自动 Embedding 服务未启用或配置不可用。"), { statusCode: 503 });
  const documents = "documents" in scope ? scope.documents : store.listReviewDocuments({ ...scope, limit: Math.min(scope.limit ?? 100, 100) });
  const pending = new ReviewIndexingService(store, service).indexDocuments(scope.orgId, scope.sourceType, documents).catch(() => {});
  const tasks = running.get(store) ?? new Set<Promise<void>>();
  tasks.add(pending); running.set(store, tasks);
  void pending.then(() => tasks.delete(pending));
  return { accepted: true as const, sourceType: scope.sourceType, profile: service.profile, documentCount: documents.length };
}
export async function waitForReviewIndexing(store: Store): Promise<void> {
  while (running.get(store)?.size) await Promise.all([...running.get(store)!]);
}
