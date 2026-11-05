import type { DataCoverageFilter, DataCoverageReport, ReviewDocumentInput, ReviewSearchInput, ReviewSearchResult } from "@amazon-monitor/shared";
import { request, clearRequestCache } from "./api-base";

type ImportBody = { sourceType: ReviewDocumentInput["sourceType"]; sourceReference: string; authorizationReference: string | null }
  & ({ format: "json"; documents: unknown } | { format: "csv"; csv: string });
export const reviewDocumentsApi = {
  import: (body: ImportBody) => {
    clearRequestCache("/review-documents");
    clearRequestCache("/data-quality/coverage");
    return request<{ inserted: number; updated: number; semanticIndexing?: "accepted" | "not_configured" }>("/review-documents/import", { method: "POST", body: JSON.stringify(body) });
  },
  search: (body: Omit<ReviewSearchInput, "orgId">) => request<ReviewSearchResult>("/review-documents/search", { method: "POST", body: JSON.stringify(body) }),
  coverage: (filter: Omit<DataCoverageFilter, "orgId">) => {
    const params = new URLSearchParams({ from: filter.from, to: filter.to });
    if (filter.marketplace) params.set("marketplace", filter.marketplace);
    if (filter.asins) params.set("asins", filter.asins.join(","));
    if (filter.categoryId) params.set("categoryId", String(filter.categoryId));
    if (filter.reviewSourceType) params.set("reviewSourceType", filter.reviewSourceType);
    if (filter.limit) params.set("limit", String(filter.limit));
    if (filter.offset) params.set("offset", String(filter.offset));
    return request<DataCoverageReport>(`/data-quality/coverage?${params}`);
  },
};
