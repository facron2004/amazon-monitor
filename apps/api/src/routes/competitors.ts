import express, {
  type Express,
  type Request,
  type RequestHandler,
} from "express";
import type { Store } from "../store.js";
import { parseCompetitorCsv } from "../services/competitor-csv-import.js";
import {
  getCompetitorTimeline,
  listCompetitorSnapshotEvidence,
} from "../services/competitor-history-service.js";
import { optionalNumber, optionalString } from "./http-utils.js";
import { requireSessionContext, requireSessionOrganizationId } from "./session-scope.js";
import {
  categoryCompetitorSchema,
  competitorKeySchema,
  limitDaysQuerySchema,
  manualCompetitorSchema,
  validateBody,
  validateIdParam,
  validateQuery,
} from "./validation.js";
import {
  buildReviewThemes,
  hasBusinessCapability,
  isoDate,
  isAllowedAmazonHost,
  normalizeAmazonMarketplaceHost,
  type CompetitorCsvImportError,
  type CompetitorCsvImportResult,
  type CompetitorSourceType,
  type CompetitorPoolItem,
  type CreateManualCompetitorInput,
} from "@amazon-monitor/shared";
import { z } from "zod";

/**
 * Fields the competitor pool list does not ship to the browser.
 *
 * The pool view filters, sorts and renders client-side, so the endpoint has to
 * stay a full (unpaginated) list — but of the 33 mapped fields it only consumes
 * 23. The dropped ones are worth ~1 MB of the 2.2 MB body, and the body is
 * where this endpoint's latency lives (SQL read ≈ 10 ms, 2.2 MB response
 * ≈ 50 ms), so trimming them is the highest-leverage change available here.
 *
 * Every entry was verified unused across `apps/web/src` (the pool table,
 * drawer, filters, KBIs and composables):
 *   - orgId              every request is already organization-scoped server-side
 *   - firstSeenKeyword   keyword provenance is not rendered in the pool views
 *   - lastSeenDate       the pool renders firstSeenDate, not last-seen
 *   - bestRank           the pool renders latestRank, not the all-time best
 *   - latestBsrText      BSR free text is not rendered
 *   - latestBestsellerRanks  only latestBsrRank/latestBsrCategory are rendered
 *   - firstSeenSource    provenance string is not rendered
 *   - latestProductUrl   the "open on Amazon" action resolves the URL through
 *                        `/api/competitors/:asin/link` and only falls back to
 *                        `https://<marketplace>/dp/<asin>` when that fails
 *   - createdAt/updatedAt audit timestamps are not rendered
 */
const COMPETITOR_LIST_OMITTED_FIELDS = [
  "orgId",
  "firstSeenKeyword",
  "lastSeenDate",
  "bestRank",
  "latestBsrText",
  "latestBestsellerRanks",
  "firstSeenSource",
  "latestProductUrl",
  "createdAt",
  "updatedAt",
] as const satisfies ReadonlyArray<keyof CompetitorPoolItem>;

type CompetitorListOmittedField =
  (typeof COMPETITOR_LIST_OMITTED_FIELDS)[number];

/** Pool-list payload: the full row minus the fields the browser never reads. */
export type CompetitorListPayloadItem = Omit<
  CompetitorPoolItem,
  CompetitorListOmittedField
>;

/**
 * Copy the row into a fresh object without the omitted fields. Returning a new
 * object (instead of `delete`) keeps the store's own item — which callers such
 * as the EV/pipeline code reuse — untouched.
 *
 * The four detail-page facts (A+ / video / brand story / date first available)
 * are tri-state and only populated for rows whose detail page was actually read
 * (137 of 1285 rows in the production dataset). Shipping `null` for every other
 * row would add ≈110 KB to the body for no information, so an unknown flag is
 * left out of the payload entirely; the drawer and the pool table already treat
 * "missing" and `null` identically (see `apps/web/src/utils/listing-assets.ts`).
 */
function toCompetitorListPayload(
  item: CompetitorPoolItem,
): CompetitorListPayloadItem {
  const {
    orgId: _orgId,
    firstSeenKeyword: _firstSeenKeyword,
    lastSeenDate: _lastSeenDate,
    bestRank: _bestRank,
    latestBsrText: _latestBsrText,
    latestBestsellerRanks: _latestBestsellerRanks,
    firstSeenSource: _firstSeenSource,
    latestProductUrl: _latestProductUrl,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    hasAplusContent,
    hasVideo,
    hasBrandStory,
    dateFirstAvailable,
    ...rest
  } = item;
  void [
    _orgId,
    _firstSeenKeyword,
    _lastSeenDate,
    _bestRank,
    _latestBsrText,
    _latestBestsellerRanks,
    _firstSeenSource,
    _latestProductUrl,
    _createdAt,
    _updatedAt,
  ];
  return {
    ...rest,
    ...(hasAplusContent === null ? {} : { hasAplusContent }),
    ...(hasVideo === null ? {} : { hasVideo }),
    ...(hasBrandStory === null ? {} : { hasBrandStory }),
    ...(dateFirstAvailable ? { dateFirstAvailable } : {}),
  };
}

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const competitorSnapshotQuerySchema = z.object({
  date: dateSchema.optional(),
  startDate: dateSchema.optional(),
  endDate: dateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(1000).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});
const competitorTimelineQuerySchema = z.object({
  date: dateSchema.optional(),
  limitDays: z.coerce.number().int().min(1).max(180).optional(),
});

function requireCompetitorManagement(request: Request): void {
  const ctx = requireSessionContext(request);
  if (!hasBusinessCapability(ctx.user.role, "manage_competitors")) {
    throw Object.assign(
      new Error("Forbidden: role cannot manage competitors"),
      { statusCode: 403 },
    );
  }
}

function isAmazonUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return isAllowedAmazonHost(parsed.hostname);
  } catch {
    return false;
  }
}

export function registerCompetitorRoutes(app: Express, store: Store): void {
  const csvBodyParser = express.text({
    type: ["text/csv", "application/csv"],
    limit: "2mb",
  });
  const importCsvHandler: RequestHandler = (request, response) => {
    requireCompetitorManagement(request);
    const ctx = requireSessionContext(request);
    if (typeof request.body !== "string") {
      throw Object.assign(
        new Error("CSV body must use text/csv content type"),
        { statusCode: 400 },
      );
    }

    const rows = parseCompetitorCsv(request.body);
    const inputs: CreateManualCompetitorInput[] = [];
    const errors: CompetitorCsvImportError[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const parsed = manualCompetitorSchema.safeParse({
        asin: row.values.asin,
        marketplace: row.values.marketplace,
        title: row.values.title,
        brand: row.values.brand || null,
      });
      if (!parsed.success) {
        errors.push({
          row: row.row,
          asin: row.values.asin || null,
          message: formatValidationIssues(parsed.error.issues),
        });
        continue;
      }

      const input = {
        ...parsed.data,
        marketplace: normalizeAmazonMarketplaceHost(parsed.data.marketplace),
      };
      const key = `${input.marketplace}:${input.asin}`;
      if (seen.has(key)) {
        errors.push({
          row: row.row,
          asin: input.asin,
          message: "Duplicate ASIN and marketplace in CSV",
        });
        continue;
      }
      seen.add(key);
      inputs.push(input);
    }

    store.createManualCompetitors(inputs, ctx.organization.id);
    const result: CompetitorCsvImportResult = {
      totalRows: rows.length,
      importedCount: inputs.length,
      failedCount: errors.length,
      errors,
    };
    response.json(result);
  };

  app.post("/api/competitors/import/csv", csvBodyParser, importCsvHandler);
  app.post("/api/competitors/import", csvBodyParser, importCsvHandler);

  app.post("/api/competitors", (request, response) => {
    requireCompetitorManagement(request);
    const ctx = requireSessionContext(request);
    const data = validateBody(manualCompetitorSchema, request.body);
    response.status(201).json(
      store.createManualCompetitor(
        {
          ...data,
          marketplace: normalizeAmazonMarketplaceHost(data.marketplace),
        },
        ctx.organization.id,
      ),
    );
  });

  app.post("/api/competitors/from-category", (request, response) => {
    requireCompetitorManagement(request);
    const ctx = requireSessionContext(request);
    const data = validateBody(categoryCompetitorSchema, request.body);
    const competitor = store.addCategoryCompetitor(
      data.asin,
      data.categoryId,
      ctx.organization.id,
    );
    if (!competitor) {
      response.status(404).json({ message: "category product not found" });
      return;
    }
    response.status(201).json(competitor);
  });

  app.get("/api/competitors", (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const keywordId = optionalNumber(request.query.keywordId);
    const keyword = optionalString(request.query.keyword);
    const sourceType = parseCompetitorSourceType(request.query.sourceType);
    const tier = parseCompetitorTier(request.query.tier);
    const priceMin = optionalNumber(request.query.priceMin);
    const priceMax = optionalNumber(request.query.priceMax);
    response.setHeader(
      "Cache-Control",
      "private, max-age=8, stale-while-revalidate=20",
    );
    response.json(
      store
        .listCompetitors({
          orgId: organizationId,
          keywordId,
          keyword,
          sourceType,
          tier,
          priceMin,
          priceMax,
        })
        .map(toCompetitorListPayload),
    );
  });

  app.get("/api/competitors/kpis", (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const date = isoDate();
    store.captureCompetitorDailyKpiSnapshot(organizationId, date);
    response.setHeader("Cache-Control", "private, no-store");
    response.json(store.getCompetitorKpiComparison(organizationId, date));
  });

  app.get("/api/competitors/:id/snapshots", (request, response) => {
    const ctx = requireSessionContext(request);
    const competitor = store.getCompetitor(
      validateIdParam(request.params.id),
      ctx.organization.id,
    );
    if (!competitor) {
      response.status(404).json({ message: "competitor not found" });
      return;
    }
    const query = validateQuery(competitorSnapshotQuerySchema, request.query);
    if (query.startDate && query.endDate && query.startDate > query.endDate) {
      response
        .status(400)
        .json({ message: "startDate must not be later than endDate" });
      return;
    }
    response.json(listCompetitorSnapshotEvidence(store, competitor, query));
  });

  app.get("/api/competitors/:id/timeline", (request, response) => {
    const ctx = requireSessionContext(request);
    const competitor = store.getCompetitor(
      validateIdParam(request.params.id),
      ctx.organization.id,
    );
    if (!competitor) {
      response.status(404).json({ message: "competitor not found" });
      return;
    }
    const query = validateQuery(competitorTimelineQuerySchema, request.query);
    response.json(getCompetitorTimeline(store, competitor, query));
  });

  app.get("/api/competitors/:id", (request, response) => {
    const ctx = requireSessionContext(request);
    const competitor = store.getCompetitor(
      validateIdParam(request.params.id),
      ctx.organization.id,
    );
    if (!competitor) {
      response.status(404).json({ message: "competitor not found" });
      return;
    }
    response.json(competitor);
  });

  app.get("/api/competitor-folders", (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    response.setHeader(
      "Cache-Control",
      "private, max-age=15, stale-while-revalidate=30",
    );
    response.json(store.listCompetitorFolders(organizationId));
  });

  app.get("/api/category-products/:asin/link", (request, response) => {
    const ctx = requireSessionContext(request);
    const result = store.getCategoryProductLink(
      request.params.asin,
      optionalNumber(request.query.categoryId),
      ctx.organization.id,
    );
    if (!result) {
      response.status(404).json({ message: "category product link not found" });
      return;
    }
    response.json(result);
  });

  app.get("/api/category-products/:asin/open", (request, response) => {
    const ctx = requireSessionContext(request);
    const result = store.getCategoryProductLink(
      request.params.asin,
      optionalNumber(request.query.categoryId),
      ctx.organization.id,
    );
    if (!result) {
      response.status(404).json({ message: "category product link not found" });
      return;
    }
    if (!isAmazonUrl(result.url)) {
      response
        .status(400)
        .json({ message: "Invalid redirect URL: not an Amazon domain" });
      return;
    }
    response.redirect(result.url);
  });

  app.get("/api/competitors/:asin/reviews", (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const asin = String(request.params.asin ?? "").trim().toUpperCase();
    if (!/^[A-Z0-9]{10}$/.test(asin)) {
      response.status(400).json({ message: "invalid asin" });
      return;
    }
    const competitor = store.listCompetitors({ orgId: organizationId, asins: [asin] })[0];
    if (!competitor) {
      response.status(404).json({ message: "competitor not found" });
      return;
    }
    const limit = Math.min(100, Math.max(1, Math.floor(optionalNumber(request.query.limit) ?? 20)));
    const offset = Math.max(0, Math.floor(optionalNumber(request.query.offset) ?? 0));
    const samples = store.listCompetitorReviewSamples({
      orgId: organizationId,
      asin,
      marketplace: competitor.marketplace,
      limit,
      offset
    });
    // "What do buyers complain about them" is only actionable next to "what do
    // buyers complain about us", so the same lexicon runs over our own reviews.
    const ninetyDaysAgo = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    const ownReviews = store.listProductReviews({ orgId: organizationId, startDate: ninetyDaysAgo, limit: 500 });
    response.setHeader("Cache-Control", "private, max-age=30, stale-while-revalidate=60");
    response.json({
      asin,
      marketplace: competitor.marketplace,
      limit,
      offset,
      samples,
      themes: buildReviewThemes(samples),
      ownThemes: buildReviewThemes(
        ownReviews.map((review) => ({ title: review.title, body: review.body, rating: review.rating }))
      ),
      ownReviewCount: ownReviews.length
    });
  });

  app.get("/api/competitors/:asin/link", (request, response) => {
    const result = store.getProductLink(
      request.params.asin,
      optionalNumber(request.query.keywordId),
      requireSessionOrganizationId(request),
    );
    if (!result) {
      response.status(404).json({ message: "product link not found" });
      return;
    }
    response.json(result);
  });

  app.get("/api/competitors/:asin/open", (request, response) => {
    const result = store.getProductLink(
      request.params.asin,
      optionalNumber(request.query.keywordId),
      requireSessionOrganizationId(request),
    );
    if (!result) {
      response.status(404).json({ message: "product link not found" });
      return;
    }
    if (!isAmazonUrl(result.url)) {
      response
        .status(400)
        .json({ message: "Invalid redirect URL: not an Amazon domain" });
      return;
    }
    response.redirect(result.url);
  });

  app.get("/api/products/:asin/activity-calendar", (request, response) => {
    const organizationId = requireSessionOrganizationId(request);
    const query = validateQuery(limitDaysQuerySchema, request.query);
    response.setHeader(
      "Cache-Control",
      "private, max-age=30, stale-while-revalidate=60",
    );
    const result = store.getProductActivityCalendar(request.params.asin, {
      orgId: organizationId,
      marketplace: optionalString(request.query.marketplace),
      date: optionalString(request.query.date),
      limitDays: query.limitDays,
    });
    if (!result) {
      response
        .status(404)
        .json({ message: "product activity calendar not found" });
      return;
    }
    const activityDates = new Set(result.days.map((day) => day.date));
    const insightEvents = store
      .listInsightEvents({
        orgId: organizationId,
        asin: result.asin,
        eventType: "LISTING_CHANGED",
        limit: 1000,
      })
      .filter((event) => activityDates.has(event.eventDate));
    response.json({
      ...result,
      summary: {
        ...result.summary,
        eventCount: result.summary.eventCount + insightEvents.length,
      },
      insightEvents,
    });
  });

  app.patch("/api/competitors/:asin/key", (request, response) => {
    requireCompetitorManagement(request);
    const ctx = requireSessionContext(request);
    const data = validateBody(competitorKeySchema, request.body);
    const result = store.setKeyCompetitor(
      request.params.asin,
      data.isKeyCompetitor,
      ctx.organization.id,
    );
    if (!result) {
      response.status(404).json({ message: "competitor not found" });
      return;
    }
    response.json(result);
  });
}

function parseCompetitorSourceType(
  value: unknown,
): CompetitorSourceType | undefined {
  return value === "keyword" ||
    value === "category" ||
    value === "hybrid" ||
    value === "manual"
    ? value
    : undefined;
}

function formatValidationIssues(
  issues: Array<{ path: PropertyKey[]; message: string }>,
): string {
  const labels: Record<string, string> = {
    asin: "ASIN",
    marketplace: "站点",
    title: "商品标题",
    brand: "品牌",
  };
  return issues
    .map((issue) => {
      const label = labels[String(issue.path[0])] ?? issue.path.join(".");
      return issue.message.startsWith(label)
        ? issue.message
        : `${label}: ${issue.message}`;
    })
    .join("; ");
}

function parseCompetitorTier(
  value: unknown,
): "core" | "rising" | "activity" | "watch" | undefined {
  return value === "core" ||
    value === "rising" ||
    value === "activity" ||
    value === "watch"
    ? value
    : undefined;
}
