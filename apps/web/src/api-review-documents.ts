import type { ReviewDocumentInput, ReviewSearchInput, ReviewSearchResult } from "@amazon-monitor/shared";
import { request, clearRequestCache } from "./api-base";

type ImportBody = { sourceType: ReviewDocumentInput["sourceType"]; sourceReference: string; authorizationReference: string | null }
  & ({ format: "json"; documents: unknown } | { format: "csv"; csv: string });
export const reviewDocumentsApi = {
  import: (body: ImportBody) => {
    clearRequestCache("/review-documents");
    return request<{ inserted: number; updated: number }>("/review-documents/import", { method: "POST", body: JSON.stringify(body) });
  },
  search: (body: Omit<ReviewSearchInput, "orgId">) => request<ReviewSearchResult>("/review-documents/search", { method: "POST", body: JSON.stringify(body) }),
};
