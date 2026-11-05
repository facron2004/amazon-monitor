import { describe, expect, it } from "vitest";
import { reviewInsightDocument } from "../test-support/review-insight-fixtures.js";
import { chunkReviewDocument, MAX_REVIEW_CHUNK_CHARACTERS, reviewDocumentText, reviewEmbeddingInputHash } from "./review-chunking.js";

describe("versioned Review/QA chunk offsets", () => {
  it("keeps a short review and complete QA pair together with exact canonical offsets", () => {
    for (const documentType of ["review", "qa"] as const) {
      const document = reviewInsightDocument({ documentType, title: "Does the lid leak?", content: "Answer: Close the seal firmly." });
      const text = reviewDocumentText(document);
      expect(chunkReviewDocument(document)).toEqual([{ chunkIndex: 0, startOffset: 0, endOffset: text.length, text, inputHash: reviewEmbeddingInputHash(text) }]);
    }
  });
  it("uses paragraph/sentence boundaries for long reviews and preserves original positions", () => {
    const content = `${"First synthetic paragraph. ".repeat(42)}\n\n${"Second synthetic paragraph. ".repeat(70)}`;
    const document = reviewInsightDocument({ content });
    const chunks = chunkReviewDocument(document);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.text.length <= MAX_REVIEW_CHUNK_CHARACTERS && content.slice(chunk.startOffset, chunk.endOffset) === chunk.text)).toBe(true);
    expect(chunks.map((chunk) => chunk.text).join("")).toBe(content);
    expect(chunks[0]!.text.endsWith("\n\n")).toBe(true);
  });
  it("does not split a question from its answer or silently truncate an oversized QA pair", () => {
    const document = reviewInsightDocument({ documentType: "qa", content: `Question: Does it leak? Answer: ${"long answer ".repeat(220)}` });
    expect(() => chunkReviewDocument(document)).toThrow(/QA pair is too long/);
  });
  it("keeps Unicode surrogate pairs intact and never combines independent documents", () => {
    const first = reviewInsightDocument({ content: `${"a".repeat(1999)}😀${"b".repeat(100)}` });
    const second = reviewInsightDocument({ asin: "B000TEST02", content: "Separate synthetic original." });
    for (const chunk of chunkReviewDocument(first)) expect(new TextDecoder().decode(new TextEncoder().encode(chunk.text))).toBe(chunk.text);
    expect(chunkReviewDocument(second)[0]!.text).toBe(second.content);
    expect(chunkReviewDocument(first).some((chunk) => chunk.text.includes(second.content))).toBe(false);
  });
});
