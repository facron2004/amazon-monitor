import type { ReviewSearchInput, ReviewEmbeddingSearchInfo } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { getReviewEmbeddingService } from "./review-embedding-service.js";
import { reviewEmbeddingInputHash } from "./review-chunking.js";

export async function generateReviewQueryEmbedding(store: Store, input: ReviewSearchInput) {
  const configured = getReviewEmbeddingService(store);
  const info: ReviewEmbeddingSearchInfo = { origin: "unavailable", profile: configured.service?.profile ?? null,
    fallbackReason: configured.reason, callIds: [] };
  if (!configured.service) return { vector: null, candidates: [], info, candidateTruncated: false };
  const profile = configured.service.profile;
  const candidates = store.listReviewEmbeddingCandidates({ ...input, limit: 1000 }, profile);
  const candidateTruncated = candidates.length === 1000 && store.listReviewEmbeddingCandidates({ ...input, limit: 1, offset: 1000 }, profile).length > 0;
  if (!candidates.length) return { vector: null, candidates, info: { ...info, fallbackReason: "no_ready_index" }, candidateTruncated };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const embedded = await Promise.race([configured.service.embed(input.orgId, input.sourceType, "query", [input.query], controller.signal), new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error("query_timeout")); }, 12_000);
    })]);
    const value = embedded.values.get(reviewEmbeddingInputHash(input.query));
    return { vector: value?.vector ?? null, candidates, candidateTruncated,
      info: { ...info, origin: value?.vector ? value.cacheHit ? "cache" as const : "generated" as const : "unavailable" as const,
        fallbackReason: value?.errorCode ?? null, callIds: embedded.callIds } };
  } catch { return { vector: null, candidates, info: { ...info, fallbackReason: "query_timeout_or_unavailable" }, candidateTruncated }; }
  finally { if (timer) clearTimeout(timer); }
}
