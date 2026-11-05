import { randomUUID } from "node:crypto";
import type { ReviewDocumentSource } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { reviewEmbeddingInputHash } from "./review-chunking.js";
import { loadReviewEmbeddingProvider, ReviewEmbeddingError, type ReviewEmbeddingProvider, type ReviewEmbeddingUsage } from "./review-embedding-provider.js";

export interface ReviewEmbeddingValue { cacheId: number; vector: number[] | null; cacheHit: boolean; errorCode: string | null }
export interface ReviewEmbeddingValues { values: Map<string, ReviewEmbeddingValue>; callIds: string[] }
const emptyUsage: ReviewEmbeddingUsage = { inputTokens: null, totalTokens: null };

export class ReviewEmbeddingService {
  private readonly active = new Set<Promise<void>>();
  readonly profile;
  constructor(private readonly store: Store, readonly provider: ReviewEmbeddingProvider) { this.profile = provider.profile; }

  private async limited<T>(work: () => Promise<T>): Promise<T> {
    while (this.active.size >= 2) await Promise.race(this.active);
    let release!: () => void;
    const slot = new Promise<void>((resolve) => { release = resolve; });
    this.active.add(slot);
    try { return await work(); } finally { this.active.delete(slot); release(); }
  }

  async embed(orgId: number, sourceType: ReviewDocumentSource, purpose: "document" | "query", inputs: string[], signal?: AbortSignal): Promise<ReviewEmbeddingValues> {
    const texts = [...new Map(inputs.map((text) => [reviewEmbeddingInputHash(text), text])).entries()];
    const values = new Map<string, ReviewEmbeddingValue>();
    const callIds: string[] = [];
    const batches = Array.from({ length: Math.ceil(texts.length / 16) }, (_, index) => texts.slice(index * 16, (index + 1) * 16));
    for (let start = 0; start < batches.length; start += 2) {
      await Promise.all(batches.slice(start, start + 2).map((batch) => this.limited(async () => {
        signal?.throwIfAborted();
        const token = randomUUID();
        const claims = batch.map(([hash, text]) => ({ hash, text, claim: this.store.claimReviewEmbeddingCache({ orgId, sourceType,
          providerId: this.profile.providerId, model: this.profile.model, dimension: this.profile.dimension, inputHash: hash }, token,
        new Date(Date.now() + 60_000).toISOString()) }));
        for (const { hash, claim } of claims) {
          if (claim.state !== "claimed") values.set(hash, { cacheId: claim.id, vector: claim.vector, cacheHit: claim.state === "ready", errorCode: claim.state === "busy" ? "embedding_busy" : null });
        }
        const pending = claims.filter((item) => item.claim.state === "claimed");
        if (!pending.length) return;
        let failure = "embedding_failed";
        try {
          for (let attempt = 1; attempt <= 3; attempt += 1) {
            signal?.throwIfAborted();
            const id = randomUUID(); callIds.push(id);
            const rate = this.provider.usdPerMillionInputTokens;
            this.store.startReviewEmbeddingCall({ id, orgId, sourceType, ...this.profile, purpose, inputCount: pending.length, attempt,
              usdPerMillionInputTokens: rate, startedAt: new Date().toISOString() });
            const controller = new AbortController();
            const abort = () => controller.abort();
            signal?.addEventListener("abort", abort, { once: true });
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              const result = await Promise.race([this.provider.embed(pending.map((item) => item.text), controller.signal), new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => { controller.abort(); reject(new ReviewEmbeddingError("timeout_outcome_unknown")); }, 10_000);
              })]);
              if (result.vectors.length !== pending.length || result.vectors.some((vector) => vector.length !== this.profile.dimension
                || !vector.every(Number.isFinite) || !vector.some((number) => number !== 0))) throw new ReviewEmbeddingError("invalid_embedding_vectors", false, result.usage);
              for (const [position, item] of pending.entries()) {
                const vector = result.vectors[position]!;
                const saved = this.store.completeReviewEmbeddingCache(orgId, item.claim.id, token, vector);
                values.set(item.hash, { cacheId: item.claim.id, vector: saved ? vector : null, cacheHit: false, errorCode: saved ? null : "embedding_lease_lost" });
              }
              this.store.finishReviewEmbeddingCall(orgId, id, { status: "succeeded", ...result.usage,
                estimatedCostUsd: rate !== null && result.usage.inputTokens !== null ? result.usage.inputTokens * rate / 1_000_000 : null,
                errorCode: null, completedAt: new Date().toISOString() });
              return;
            } catch (error) {
              const known = error instanceof ReviewEmbeddingError ? error : new ReviewEmbeddingError(controller.signal.aborted ? "timeout_outcome_unknown" : "embedding_provider_error");
              failure = known.code;
              const usage = known.usage ?? emptyUsage;
              this.store.finishReviewEmbeddingCall(orgId, id, { status: "failed", ...usage,
                estimatedCostUsd: rate !== null && usage.inputTokens !== null ? usage.inputTokens * rate / 1_000_000 : null,
                errorCode: known.code, completedAt: new Date().toISOString() });
              if (!known.retryable || attempt === 3 || signal?.aborted) break;
            } finally {
              if (timer) clearTimeout(timer);
              signal?.removeEventListener("abort", abort);
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 200 * attempt));
          }
        } finally {
          for (const item of pending) if (!values.has(item.hash)) {
            this.store.failReviewEmbeddingCache(orgId, item.claim.id, token, failure);
            values.set(item.hash, { cacheId: item.claim.id, vector: null, cacheHit: false, errorCode: failure });
          }
        }
      })));
    }
    return { values, callIds };
  }
}

const services = new WeakMap<Store, { service: ReviewEmbeddingService | null; reason: "disabled" | "invalid_configuration" | null }>();
export function configureReviewEmbeddingProvider(store: Store, provider: ReviewEmbeddingProvider | null): void {
  services.set(store, { service: provider ? new ReviewEmbeddingService(store, provider) : null, reason: provider ? null : "disabled" });
}
export function getReviewEmbeddingService(store: Store) {
  const existing = services.get(store);
  if (existing) return existing;
  const loaded = loadReviewEmbeddingProvider();
  const result = { service: loaded.provider ? new ReviewEmbeddingService(store, loaded.provider) : null, reason: loaded.reason };
  services.set(store, result);
  return result;
}
