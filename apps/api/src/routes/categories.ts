import type { Express, RequestHandler } from "express";
import {
  buildBrandMatrixSnapshots,
  classifyBrandQuadrants,
  findBrandPriceQualityOpportunities,
  summarizePricePercentiles,
  isoDateOffset,
  summarizeBrandQuadrants
} from "@amazon-monitor/shared";
import type { AmazonBestSellerCollector } from "../category-pipeline.js";
import { ts } from "../log.js";
import { isoDate } from "../pipeline.js";
import { opportunityMinProducts, opportunityRatingFloor } from "../amazon/config.js";
import type { Store } from "../store.js";
import { asyncHandler, getDate, optionalBoolean, optionalNumber, optionalString } from "./http-utils.js";
import { requireSessionOrganizationId } from "./session-scope.js";
import {
  categoryDiffQuerySchema,
  categoryInputSchema,
  categoryPatchSchema,
  categorySignalQuerySchema,
  resolveCollectionDate,
  validateBody,
  validateIdParam,
  validateQuery
} from "./validation.js";

export function registerCategoryRoutes(app: Express, store: Store, options: { categoryCollector?: AmazonBestSellerCollector; collectLimiter?: RequestHandler } = {}): void {
  const collectGuard: RequestHandler[] = options.collectLimiter ? [options.collectLimiter] : [];

  app.get("/api/categories", (request, response) => {
    response.json(store.listCategoryMonitors({ orgId: requireSessionOrganizationId(request) }));
  });

  app.post("/api/categories", asyncHandler(async (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const data = validateBody(categoryInputSchema, request.body);
    response.status(201).json(
      store.createCategoryMonitor({
        orgId: organizationId,
        name: data.name,
        marketplace: data.marketplace,
        categoryUrl: data.categoryUrl,
        categoryPath: data.categoryPath ?? null,
        crawlTopN: data.crawlTopN ?? 100,
        status: data.status === "disabled" ? "disabled" : "enabled"
      })
    );
  }));

  app.post("/api/categories/collect/run", ...collectGuard, asyncHandler(async (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const date = resolveCollectionDate(
      optionalString(request.body?.date),
      optionalBoolean(request.body?.confirmHistoricalDate) ?? false
    );
    const forceRefresh = optionalBoolean(request.body?.forceRefresh) ?? false;
    const categories = store.listCategoryMonitors({ orgId: organizationId, status: "enabled" });
    const jobs = store.pushJobs("category", categories, date, { forceRefresh });
    console.log(`[${ts()}] [API] Category collect all requested: ${jobs.length} category jobs queued, date=${date}`);
    response.status(202).json(jobs);
  }));

  app.patch("/api/categories/:id", asyncHandler(async (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const id = validateIdParam(request.params.id);
    if (!store.getCategoryMonitor(id, organizationId)) {
      response.status(404).json({ message: "Category not found" });
      return;
    }
    const data = validateBody(categoryPatchSchema, request.body);
    response.json(
      store.updateCategoryMonitor(id, {
        name: data.name,
        marketplace: data.marketplace,
        categoryUrl: data.categoryUrl,
        categoryPath: data.categoryPath,
        crawlTopN: data.crawlTopN,
        status: data.status
      }, organizationId)
    );
  }));

  app.delete("/api/categories/:id", asyncHandler(async (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const id = validateIdParam(request.params.id);
    if (!store.getCategoryMonitor(id, organizationId)) {
      response.status(404).json({ message: "Category not found" });
      return;
    }
    store.deleteCategoryMonitor(id, organizationId);
    response.status(204).end();
  }));

  app.post("/api/categories/:id/collect", ...collectGuard, asyncHandler(async (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const id = validateIdParam(request.params.id);
    if (!store.getCategoryMonitor(id, organizationId)) {
      response.status(404).json({ message: "Category not found" });
      return;
    }
    const date = resolveCollectionDate(
      optionalString(request.body?.date),
      optionalBoolean(request.body?.confirmHistoricalDate) ?? false
    );
    const forceRefresh = optionalBoolean(request.body?.forceRefresh) ?? false;
    const job = store.pushJob("category", id, date, organizationId, { forceRefresh });
    console.log(`[${ts()}] [API] Category collect requested: category_id=${id}, date=${date}, job_id=${job.id}`);
    response.status(202).json(job);
  }));

  app.get("/api/categories/:id/detail", asyncHandler(async (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const id = validateIdParam(request.params.id);
    const detail = store.getCategoryDetail(id, getDate(request), organizationId);
    if (!detail.category) {
      response.status(404).json({ message: "Category not found" });
      return;
    }
    response.setHeader("Cache-Control", "private, max-age=15, stale-while-revalidate=30");
    response.json({
      ...detail,
      coverage: { collected: detail.snapshots.length, target: detail.category.crawlTopN },
      pricePercentiles: summarizePricePercentiles(detail.snapshots.map((snapshot) => snapshot.currentPrice))
    });
  }));

  app.get("/api/categories/:id/brand-quadrant", asyncHandler(async (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const id = validateIdParam(request.params.id);
    const date = getDate(request);
    const detail = store.getCategoryDetail(id, date, organizationId);
    if (!detail.category) {
      response.status(404).json({ message: "Category not found" });
      return;
    }
    // Prefer the persisted matrix (new rows carry avgPrice/avgRating). Rows written
    // by older versions have no price/quality evidence, so fall back to rebuilding
    // from the day's snapshots instead of reporting an empty quadrant set.
    const persistedHasEvidence = detail.brandMatrix.some(
      (row) => typeof row.avgPrice === "number" && typeof row.avgRating === "number"
    );
    const brandMatrix = persistedHasEvidence
      ? detail.brandMatrix
      : buildBrandMatrixSnapshots({
          category: detail.category,
          date,
          today: detail.snapshots,
          yesterday: store.listCategorySnapshots({
            orgId: organizationId,
            categoryId: id,
            date: isoDateOffset(date, -1)
          })
        });
    // Query overrides keep the endpoint useful for ad-hoc analysis without a restart.
    const requestedMinProducts = optionalNumber(request.query.minProducts);
    const requestedRatingFloor = optionalNumber(request.query.ratingFloor);
    const minProducts = requestedMinProducts === undefined
      ? opportunityMinProducts()
      : Math.min(100, Math.max(1, Math.floor(requestedMinProducts)));
    const ratingFloor = requestedRatingFloor === undefined
      ? opportunityRatingFloor()
      : Math.min(5, Math.max(0, requestedRatingFloor));
    const quadrants = classifyBrandQuadrants(brandMatrix, { minProducts });
    const summary = summarizeBrandQuadrants(brandMatrix, { minProducts });
    const pricePercentiles = summarizePricePercentiles(detail.snapshots.map((snapshot) => snapshot.currentPrice));
    const opportunities = findBrandPriceQualityOpportunities(brandMatrix, {
      ratingFloor,
      minProducts
    });
    // The panel refetches when the threshold toggle flips; a short private cache
    // keeps that interaction cheap without serving another user's data.
    response.setHeader("Cache-Control", "private, max-age=15, stale-while-revalidate=30");
    response.json({
      categoryId: id,
      date,
      marketplace: detail.category.marketplace,
      coverage: {
        collected: detail.snapshots.length,
        target: detail.category.crawlTopN
      },
      medianPrice: summary.medianPrice,
      medianRating: summary.medianRating,
      summary,
      quadrants,
      pricePercentiles,
      opportunities
    });
  }));

  app.get("/api/categories/:id/diff", asyncHandler(async (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const id = validateIdParam(request.params.id);
    if (!store.getCategoryMonitor(id, organizationId)) {
      response.status(404).json({ message: "Category not found" });
      return;
    }
    const query = validateQuery(categoryDiffQuerySchema, request.query);
    const date = query.date ?? isoDate();
    if (query.compareDate >= date) {
      throw Object.assign(new Error("compareDate must be earlier than date"), { statusCode: 400 });
    }
    response.json(store.getCategoryDiff(id, date, query.compareDate, organizationId));
  }));

  app.get("/api/category-signals", (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const query = validateQuery(categorySignalQuerySchema, request.query);
    response.json(
      store.listCategorySignals({
        orgId: organizationId,
        date: query.date,
        categoryId: query.categoryId,
        limit: query.limit,
        offset: query.offset
      })
    );
  });
}
