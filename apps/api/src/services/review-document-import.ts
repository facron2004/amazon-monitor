import { parse } from "csv-parse/sync";
import { z } from "zod";
import { normalizeAmazonMarketplaceHost } from "@amazon-monitor/shared";

export const reviewDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u).refine((value) =>
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value, "Invalid calendar date");
export const reviewEmbeddingSchema = z.object({
  model: z.string().trim().min(1).max(200),
  vector: z.array(z.number().finite()).min(1).max(4096).refine((value) => value.some((item) => item !== 0), "Embedding must be nonzero"),
}).strict();
export const reviewDocumentBodySchema = z.object({
  marketplace: z.string().trim().min(2).max(100).transform((value) => normalizeAmazonMarketplaceHost(value).replace(/^www\./u, "")),
  asin: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{10}$/u),
  documentType: z.enum(["review", "qa"]).default("review"),
  externalId: z.string().trim().min(1).max(200),
  rating: z.number().min(1).max(5).nullable().default(null),
  reviewedAt: reviewDateSchema,
  title: z.string().trim().max(500).default(""),
  content: z.string().trim().min(4).max(20_000),
  embedding: reviewEmbeddingSchema.nullable().default(null),
}).strict();
export const reviewSearchSchema = z.object({
  marketplace: z.string().trim().min(2).max(100),
  asins: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9]{10}$/u)).min(1).max(10),
  sourceType: z.enum(["synthetic", "authorized_import"]).default("authorized_import"),
  documentType: z.enum(["review", "qa"]).optional(),
  query: z.string().trim().min(1).max(1000),
  from: reviewDateSchema.optional(), to: reviewDateSchema.optional(),
  maxRating: z.number().min(1).max(5).optional(),
  limit: z.number().int().min(1).max(50).default(10),
  mode: z.enum(["keyword", "semantic", "hybrid"]).default("keyword"),
  queryEmbedding: reviewEmbeddingSchema.optional(),
}).strict().refine((input) => !input.from || !input.to || input.from <= input.to, "Date range must be ordered");
const provenance = {
  sourceType: z.enum(["synthetic", "authorized_import"]),
  sourceReference: z.string().trim().min(1).max(2000),
  authorizationReference: z.string().trim().min(1).max(2000).nullable().default(null),
};
export const reviewImportSchema = z.discriminatedUnion("format", [
  z.object({ format: z.literal("json"), ...provenance, documents: z.array(reviewDocumentBodySchema).min(1).max(100) }).strict(),
  z.object({ format: z.literal("csv"), ...provenance, csv: z.string().min(1).max(800_000) }).strict(),
]).refine((input) => input.sourceType === "synthetic" || input.authorizationReference !== null,
  "Authorized imports require an authorization reference");

export function parseReviewImport(input: z.infer<typeof reviewImportSchema>) {
  let documents: z.infer<typeof reviewDocumentBodySchema>[];
  if (input.format === "json") documents = input.documents;
  else {
    const rows: unknown = parse(input.csv, { columns: true, bom: true, skip_empty_lines: true, trim: true, max_record_size: 100_000 });
    documents = z.array(z.record(z.string(), z.string())).min(1).max(100).parse(rows).map((row) => reviewDocumentBodySchema.parse({
      ...row, rating: row.rating ? Number(row.rating) : null,
      embedding: row.embedding ? JSON.parse(row.embedding) as unknown : null,
    }));
  }
  return documents.map((document) => ({
    ...document, sourceType: input.sourceType, sourceReference: input.sourceReference, authorizationReference: input.authorizationReference,
  }));
}
