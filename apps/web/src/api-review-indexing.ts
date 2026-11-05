import type { ReviewEmbeddingIndexStatus, ReviewIndexReceipt, ReviewIndexScope } from "@amazon-monitor/shared";
import { clearRequestCache, request } from "./api-base";

type Scope = Omit<ReviewIndexScope, "orgId">;
export const reviewIndexingApi = {
  start: (scope: Scope) => request<ReviewIndexReceipt>("/review-documents/index", { method: "POST", body: JSON.stringify(scope) }),
  status: (scope: Scope) => {
    const params = new URLSearchParams({ marketplace: scope.marketplace, asins: scope.asins.join(","), sourceType: scope.sourceType,
      limit: String(scope.limit ?? 25), offset: String(scope.offset ?? 0) });
    if (scope.from) params.set("from", scope.from); if (scope.to) params.set("to", scope.to);
    const path = `/review-documents/index-status?${params}`;
    clearRequestCache(path);
    return request<ReviewEmbeddingIndexStatus>(path);
  },
};
