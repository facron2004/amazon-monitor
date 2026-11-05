import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REVIEW_ISSUE_TAXONOMY_VERSION, type SaveReviewIssueAnnotationsInput } from "@amazon-monitor/shared";
import { createStore, initSchema } from "../store.js";
import { reviewInsightInput } from "../test-support/review-insight-fixtures.js";

describe("versioned Review issue annotation store", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  let input: SaveReviewIssueAnnotationsInput;
  beforeEach(() => {
    db = new DatabaseSync(":memory:"); initSchema(db); store = createStore(db);
    store.importReviewDocuments(1, [reviewInsightInput()]);
    const doc = store.listReviewDocuments({ orgId: 1 })[0]!;
    input = { orgId: 1, documentId: doc.id, documentContentHash: doc.contentHash, taxonomyVersion: REVIEW_ISSUE_TAXONOMY_VERSION,
      labelingMethod: "rule", modelId: null, reviewedBy: null,
      labels: [{ issueCode: "water_leak", polarity: "complaint", evidenceQuote: doc.content, confidence: null }] };
  });
  afterEach(() => db.close());

  it("deduplicates identical writes, appends human corrections, and preserves human precedence", () => {
    const first = store.saveReviewIssueAnnotations(input)[0]!;
    expect(store.saveReviewIssueAnnotations(input)[0]!.id).toBe(first.id);
    const humanInput: SaveReviewIssueAnnotationsInput = { ...input, labelingMethod: "human", reviewedBy: 1,
      labels: [{ ...input.labels[0]!, polarity: "neutral" }] };
    const correction = store.saveReviewIssueAnnotations(humanInput)[0]!;
    expect(correction).toMatchObject({ revision: 2, reviewedBy: 1, polarity: "neutral" });
    expect(store.saveReviewIssueAnnotations(input)[0]!.id).toBe(correction.id);
    expect(store.saveReviewIssueAnnotations(humanInput)[0]!.id).toBe(correction.id);
    expect(store.listReviewIssueAnnotations({ orgId: 1, documentId: input.documentId })).toEqual([correction]);
    expect(store.listReviewIssueAnnotations({ orgId: 1, documentId: input.documentId, includeHistory: true, limit: 1, offset: 1 })[0]!.id).toBe(first.id);
  });
  it("makes stale hash labels ineligible while keeping their original readable archive", () => {
    const old = store.saveReviewIssueAnnotations(input)[0]!;
    store.importReviewDocuments(1, [reviewInsightInput({ content: "The machine is noisy now.", sourceReference: "changed-synthetic-source" })]);
    expect(store.listReviewIssueAnnotations({ orgId: 1, documentId: input.documentId })).toEqual([]);
    expect(store.listReviewIssueAnnotations({ orgId: 1, documentId: input.documentId, includeHistory: true })).toHaveLength(1);
    const archive = store.getReviewIssueAnnotation(old.id, 1)!;
    expect(archive.archivedDocument).toMatchObject({ content: input.labels[0]!.evidenceQuote, contentHash: input.documentContentHash, sourceType: "synthetic", sourceReference: "synthetic-pr1-test" });
    expect(archive.archivedDocument).not.toHaveProperty("embedding");
    expect(() => store.saveReviewIssueAnnotations(input)).toThrow(/changed/);
  });
  it("isolates organizations and rejects reviewers from another tenant", () => {
    const org = store.createOrganization({ name: "Other" });
    const user = store.createUser({ orgId: org.id, username: "other-reviewer", password: "password-1234", role: "operator" });
    const annotation = store.saveReviewIssueAnnotations(input)[0]!;
    expect(store.getReviewIssueAnnotation(annotation.id, org.id)).toBeNull();
    expect(store.listReviewIssueAnnotations({ orgId: org.id, documentId: input.documentId, includeHistory: true })).toEqual([]);
    expect(() => store.saveReviewIssueAnnotations({ ...input, orgId: org.id })).toThrow(/not found/);
    expect(() => store.saveReviewIssueAnnotations({ ...input, labelingMethod: "human", reviewedBy: user.id })).toThrow(/organization/);
  });
  it("does not silently reuse an archive from a replaced source or authorization record", () => {
    const first = store.saveReviewIssueAnnotations(input)[0]!;
    store.importReviewDocuments(1, [reviewInsightInput({ sourceReference: "replacement-synthetic-source" })]);
    expect(store.getReviewDocument(input.documentId, 1)!.contentHash).toBe(input.documentContentHash);
    expect(store.listReviewIssueAnnotations({ orgId: 1, documentId: input.documentId })).toEqual([]);
    const next = store.saveReviewIssueAnnotations(input)[0]!;
    expect(next.revision).toBe(2);
    expect(store.getReviewIssueAnnotation(next.id, 1)!.archivedDocument.sourceReference).toBe("replacement-synthetic-source");
    expect(store.getReviewIssueAnnotation(first.id, 1)!.archivedDocument.sourceReference).toBe("synthetic-pr1-test");
  });
  it("rejects non-original quotes, invalid confidence and spoofed metadata atomically", () => {
    expect(() => store.saveReviewIssueAnnotations({ ...input, labels: [...input.labels, { ...input.labels[0]!, issueCode: "noise", evidenceQuote: "Fabricated statement" }] })).toThrow(/substring/);
    expect(store.listReviewIssueAnnotations({ orgId: 1, documentId: input.documentId })).toEqual([]);
    expect(() => store.saveReviewIssueAnnotations({ ...input, labels: [{ ...input.labels[0]!, confidence: NaN }] })).toThrow(/Confidence/);
    expect(() => store.saveReviewIssueAnnotations({ ...input, reviewedBy: 1 })).toThrow(/Only human/);
    expect(() => store.saveReviewIssueAnnotations({ ...input, labelingMethod: "model", modelId: null })).toThrow(/Model identity/);
  });
  it("adds its table compatibly to an existing store and tolerates repeated initialization", () => {
    const before = store.getReviewDocument(input.documentId, 1);
    db.exec("DROP TABLE review_issue_annotations");
    initSchema(db); initSchema(db);
    expect(store.getReviewDocument(input.documentId, 1)).toEqual(before);
    expect(store.saveReviewIssueAnnotations(input)).toHaveLength(1);
    expect(() => store.reset()).not.toThrow();
    expect(store.getReviewIssueAnnotation(1, 1)).toBeNull();
  });
});
