import { createHash } from "node:crypto";
import { REVIEW_EMBEDDING_SCHEMA_VERSION, type CompetitorReviewDocument } from "@amazon-monitor/shared";

export const reviewChunkVersion = REVIEW_EMBEDDING_SCHEMA_VERSION;
export const MAX_REVIEW_CHUNK_CHARACTERS = 2000;
export interface ReviewTextChunk { chunkIndex: number; startOffset: number; endOffset: number; text: string; inputHash: string }
export function reviewDocumentText(document: Pick<CompetitorReviewDocument, "title" | "content">): string {
  return document.title ? `${document.title}\n${document.content}` : document.content;
}
export function reviewEmbeddingInputHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}
export function chunkReviewDocument(document: CompetitorReviewDocument): ReviewTextChunk[] {
  const text = reviewDocumentText(document);
  if (document.documentType === "qa" && text.length > MAX_REVIEW_CHUNK_CHARACTERS) {
    throw Object.assign(new Error("QA pair is too long; import separate complete question/answer pairs"), { code: "qa_pair_too_long" });
  }
  const chunks: ReviewTextChunk[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + MAX_REVIEW_CHUNK_CHARACTERS);
    if (end < text.length) {
      const segment = text.slice(start, end);
      const paragraphs = [...segment.matchAll(/\n\n+/gu)].filter((match) => match.index + match[0].length >= MAX_REVIEW_CHUNK_CHARACTERS / 2);
      const boundary = paragraphs.at(-1) ?? [...segment.matchAll(/[.!?。！？](?:\s+|$)/gu)].at(-1);
      if (boundary && boundary.index + boundary[0].length >= MAX_REVIEW_CHUNK_CHARACTERS / 2) end = start + boundary.index + boundary[0].length;
      if (/[\uD800-\uDBFF]/u.test(text[end - 1] ?? "") && /[\uDC00-\uDFFF]/u.test(text[end] ?? "")) end -= 1;
    }
    const content = text.slice(start, end);
    if (content.trim()) chunks.push({ chunkIndex: chunks.length, startOffset: start, endOffset: end, text: content, inputHash: reviewEmbeddingInputHash(content) });
    start = end;
  }
  return chunks;
}
