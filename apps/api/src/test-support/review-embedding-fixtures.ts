import { REVIEW_EMBEDDING_SCHEMA_VERSION, type ReviewEmbeddingProfile } from "@amazon-monitor/shared";
import type { ReviewEmbeddingProvider } from "../services/review-embedding-provider.js";

// Deterministic synthetic vectors test plumbing only, never a semantic-quality or provider benchmark.
export function syntheticReviewEmbeddingProvider(patch: Partial<ReviewEmbeddingProfile> = {}) {
  const calls: string[][] = [];
  const profile: ReviewEmbeddingProfile = { providerId: "synthetic-provider-v1", model: "synthetic-embedding-3", dimension: 3,
    schemaVersion: REVIEW_EMBEDDING_SCHEMA_VERSION, ...patch };
  const provider: ReviewEmbeddingProvider = { profile, usdPerMillionInputTokens: null,
    async embed(inputs) {
      calls.push([...inputs]);
      return { vectors: inputs.map((text) => {
        const index = /leak|wet|puddle|seal|漏水/iu.test(text) ? 0 : /nois|loud|噪音/iu.test(text) ? 1 : 2;
        return Array.from({ length: profile.dimension }, (_, position) => position === Math.min(index, profile.dimension - 1) ? 1 : 0);
      }), usage: { inputTokens: null, totalTokens: null } };
    } };
  return { provider, calls };
}
