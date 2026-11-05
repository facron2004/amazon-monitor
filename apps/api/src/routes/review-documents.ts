import type { Express, Request } from "express";
import { hasBusinessCapability, normalizeAmazonMarketplaceHost, type CompetitorReviewDocument, type ReviewEmbeddingIndexStatus, type SessionContext } from "@amazon-monitor/shared";
import { z } from "zod";
import type { Store } from "../store.js";
import { asyncHandler } from "./http-utils.js";
import { validateBody, validateIdParam, validateQuery } from "./validation.js";
import { parseReviewImport, reviewImportSchema, reviewSearchSchema, reviewDateSchema } from "../services/review-document-import.js";
import { ReviewRetrievalService } from "../services/review-retrieval-service.js";
import { getReviewEmbeddingService } from "../services/review-embedding-service.js";
import { startReviewIndexing } from "../services/review-indexing-service.js";

const indexScopeSchema = z.object({
  marketplace: z.string().trim().min(2).max(100).transform((value) => normalizeAmazonMarketplaceHost(value).replace(/^www\./u, "")),
  asins: z.array(z.string().trim().toUpperCase().regex(/^[A-Z0-9]{10}$/u)).min(1).max(10),
  sourceType: z.enum(["synthetic", "authorized_import"]).default("authorized_import"),
  from: reviewDateSchema.optional(), to: reviewDateSchema.optional(),
  documentType: z.enum(["review", "qa"]).optional(), maxRating: z.coerce.number().min(1).max(5).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25), offset: z.coerce.number().int().min(0).default(0),
}).strict().refine((value) => !value.from || !value.to || value.from <= value.to, "Date range must be ordered");

function context(request: Request, write = false): SessionContext {
  const value = (request as Request & { sessionContext?: SessionContext }).sessionContext;
  if (!value) throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  if (write && !hasBusinessCapability(value.user.role, "manage_data_sources")) throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
  return value;
}
export function registerReviewDocumentRoutes(app: Express, store: Store): void {
  app.post("/api/review-documents/import", asyncHandler(async (request, response) => {
    const current = context(request, true);
    const input = validateBody(reviewImportSchema, request.body);
    let documents;
    try { documents = parseReviewImport(input); }
    catch (error) { throw Object.assign(new Error(error instanceof Error ? error.message : "Invalid review import"), { statusCode: 400 }); }
    const counts = store.importReviewDocuments(current.organization.id, documents);
    const configured = getReviewEmbeddingService(store);
    if (configured.service) startReviewIndexing(store, { orgId: current.organization.id, sourceType: input.sourceType,
      documents: documents.map((document) => store.getReviewDocumentByIdentity(current.organization.id, document)).filter((document): document is CompetitorReviewDocument => document !== null) });
    response.status(201).json({ ...counts, sourceType: input.sourceType, semanticIndexing: configured.service ? "accepted" : "not_configured" });
  }));
  app.post("/api/review-documents/index", asyncHandler(async (request, response) => {
    const current = context(request, true);
    const input = validateBody(indexScopeSchema, request.body);
    response.status(202).json(startReviewIndexing(store, { ...input, orgId: current.organization.id }));
  }));
  app.get("/api/review-documents/index-status", asyncHandler(async (request, response) => {
    const current = context(request);
    const input = validateQuery(indexScopeSchema, { ...request.query,
      asins: typeof request.query.asins === "string" ? request.query.asins.split(",") : request.query.asins });
    const configured = getReviewEmbeddingService(store);
    const status: ReviewEmbeddingIndexStatus = { available: Boolean(configured.service), unavailableReason: configured.reason,
      profile: configured.service?.profile ?? null, sourceType: input.sourceType, totals: null, totalDocuments: null, documents: [], recentCalls: [],
      recentCallsScope: "organization_source_profile", limit: input.limit, offset: input.offset };
    if (configured.service) {
      Object.assign(status, store.getReviewEmbeddingIndexStatus({ ...input, orgId: current.organization.id }, configured.service.profile));
      status.recentCalls = store.listReviewEmbeddingCalls({ orgId: current.organization.id, sourceType: input.sourceType,
        ...configured.service.profile, limit: 10 });
    }
    response.json(status);
  }));
  // Search is a read-only POST because vectors and scoped filters can exceed a URL's practical size.
  app.post("/api/review-documents/search", asyncHandler(async (request, response) => {
    const current = context(request);
    const input = validateBody(reviewSearchSchema, request.body);
    response.json(await new ReviewRetrievalService(store).search({ ...input, orgId: current.organization.id }));
  }));
  app.post("/api/review-documents/rebuild-index", asyncHandler(async (request, response) => {
    const current = context(request, true);
    if (current.user.role !== "admin") throw Object.assign(new Error("Only admin can rebuild the shared review index"), { statusCode: 403 });
    store.rebuildReviewDocumentIndex();
    response.json({ rebuilt: true });
  }));
  app.get("/api/review-documents", asyncHandler(async (request, response) => {
    const current = context(request);
    const filter = validateQuery(z.object({
      marketplace: z.string().optional(), asin: z.string().regex(/^[A-Z0-9]{10}$/u).optional(),
      sourceType: z.enum(["synthetic", "authorized_import"]).default("authorized_import"),
      limit: z.coerce.number().int().min(1).max(100).default(50), offset: z.coerce.number().int().min(0).default(0),
    }), request.query);
    response.json(store.listReviewDocuments({ ...filter, asins: filter.asin ? [filter.asin] : undefined, orgId: current.organization.id }));
  }));
  app.get("/api/review-documents/:id", asyncHandler(async (request, response) => {
    const current = context(request);
    const document = store.getReviewDocument(validateIdParam(request.params.id), current.organization.id);
    if (!document) throw Object.assign(new Error("Review document not found"), { statusCode: 404 });
    response.json(document);
  }));
}
