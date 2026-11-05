import type { CompetitorReviewDocument, ReviewDocumentInput } from "@amazon-monitor/shared";

export function reviewInsightInput(patch: Partial<ReviewDocumentInput> = {}): ReviewDocumentInput {
  return { marketplace: "amazon.com", asin: "B000TEST01", documentType: "review", externalId: "synthetic-review-1",
    reviewedAt: "2026-11-01", rating: 1, title: "", content: "The lid is leaking in normal use.",
    sourceType: "synthetic", sourceReference: "synthetic-pr1-test", authorizationReference: null, embedding: null, ...patch };
}

export function reviewInsightDocument(patch: Partial<CompetitorReviewDocument> = {}): CompetitorReviewDocument {
  return { ...reviewInsightInput(), id: 1, orgId: 1, importedAt: "2026-11-05T00:00:00.000Z", contentHash: "a".repeat(64), ...patch };
}
