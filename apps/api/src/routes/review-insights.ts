import type { Express, Request } from "express";
import { z } from "zod";
import { hasBusinessCapability, REVIEW_ISSUE_TAXONOMY_VERSION, type SessionContext } from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { asyncHandler } from "./http-utils.js";
import { validateBody, validateIdParam, validateQuery } from "./validation.js";
import { analyzeReviewIssuesSchema, ReviewInsightService } from "../services/review-insight-service.js";
import { reviewIssueLabelSchema } from "../services/review-issue-labeler.js";

const humanAnnotationSchema = reviewIssueLabelSchema.extend({
  documentContentHash: z.string().regex(/^[a-f0-9]{64}$/u),
  taxonomyVersion: z.literal(REVIEW_ISSUE_TAXONOMY_VERSION).default(REVIEW_ISSUE_TAXONOMY_VERSION),
}).strict();
const annotationListSchema = z.object({
  includeHistory: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
  offset: z.coerce.number().int().min(0).default(0),
}).strict();

function context(request: Request, write = false): SessionContext {
  const session = (request as Request & { sessionContext?: SessionContext }).sessionContext;
  if (!session) throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  if (write && !hasBusinessCapability(session.user.role, "manage_data_sources")) throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
  return session;
}

export function registerReviewInsightRoutes(app: Express, store: Store): void {
  // Analysis persists local rule annotations, so it uses the existing data-management permission.
  app.post("/api/review-insights/analyze", asyncHandler(async (request, response) => {
    const session = context(request, true);
    const input = validateBody(analyzeReviewIssuesSchema, request.body);
    response.json(await new ReviewInsightService(store).analyze({ ...input, orgId: session.organization.id }));
  }));
  app.get("/api/review-documents/:id/annotations", asyncHandler(async (request, response) => {
    const session = context(request);
    const id = validateIdParam(request.params.id);
    if (!store.getReviewDocument(id, session.organization.id)) throw Object.assign(new Error("Review document not found"), { statusCode: 404 });
    const query = validateQuery(annotationListSchema, request.query);
    response.json(store.listReviewIssueAnnotations({ ...query, documentId: id, orgId: session.organization.id,
      taxonomyVersion: query.includeHistory ? undefined : REVIEW_ISSUE_TAXONOMY_VERSION }));
  }));
  app.post("/api/review-documents/:id/annotations", asyncHandler(async (request, response) => {
    const session = context(request, true);
    const input = validateBody(humanAnnotationSchema, request.body);
    const { documentContentHash, taxonomyVersion, ...label } = input;
    const annotations = store.saveReviewIssueAnnotations({ orgId: session.organization.id, documentId: validateIdParam(request.params.id),
      documentContentHash, taxonomyVersion, labels: [label], labelingMethod: "human", modelId: null, reviewedBy: session.user.id });
    response.status(201).json(annotations[0]);
  }));
  app.get("/api/review-annotations/:id", asyncHandler(async (request, response) => {
    const session = context(request);
    const annotation = store.getReviewIssueAnnotation(validateIdParam(request.params.id), session.organization.id);
    if (!annotation) throw Object.assign(new Error("Review annotation not found"), { statusCode: 404 });
    response.json(annotation);
  }));
}
