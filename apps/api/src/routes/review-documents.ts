import type { Express, Request } from "express";
import { hasBusinessCapability, type SessionContext } from "@amazon-monitor/shared";
import { z } from "zod";
import type { Store } from "../store.js";
import { asyncHandler } from "./http-utils.js";
import { validateBody, validateIdParam, validateQuery } from "./validation.js";
import { parseReviewImport, reviewImportSchema, reviewSearchSchema } from "../services/review-document-import.js";
import { ReviewRetrievalService } from "../services/review-retrieval-service.js";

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
    response.status(201).json({ ...store.importReviewDocuments(current.organization.id, documents), sourceType: input.sourceType });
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
