import type { AnalyzeReviewIssuesInput, ReviewInsightResult, ReviewIssueAnnotation, ReviewIssueAnnotationSummary, ReviewIssueLabel } from "@amazon-monitor/shared";
import { clearRequestCache, request } from "./api-base";

export const reviewInsightsApi = {
  analyze: (body: Omit<AnalyzeReviewIssuesInput, "orgId">) => request<ReviewInsightResult>("/review-insights/analyze", { method: "POST", body: JSON.stringify(body) }),
  annotation: (id: number) => request<ReviewIssueAnnotation>(`/review-annotations/${id}`),
  annotate: (documentId: number, body: ReviewIssueLabel & { documentContentHash: string }) => {
    clearRequestCache(`/review-documents/${documentId}/annotations`);
    return request<ReviewIssueAnnotationSummary>(`/review-documents/${documentId}/annotations`, { method: "POST", body: JSON.stringify(body) });
  },
};
