import type { Express, Request, RequestHandler } from "express";
import type {
  KeywordMarketSizePoint,
  KeywordMarketSizeResponse,
  KeywordSerpSummary,
  SessionContext
} from "@amazon-monitor/shared";
import type { AmazonSearchCollector } from "../amazon-collector.js";
import { ts } from "../log.js";
import { isoDate } from "../pipeline.js";
import { sortKeywordsByPriority } from "../services/keyword-priority.js";
import type { Store } from "../store.js";
import { asyncHandler, getDate, optionalBoolean, optionalNumber, optionalString } from "./http-utils.js";
import {
  keywordInputSchema,
  keywordPatchSchema,
  keywordRankMatrixQuerySchema,
  resolveCollectionDate,
  validateBody,
  validateIdParam,
  validateQuery
} from "./validation.js";

function requireSessionContext(request: Request): SessionContext {
  const context = (request as Request & { sessionContext?: SessionContext }).sessionContext;
  if (!context) throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  return context;
}

export function registerKeywordRoutes(app: Express, store: Store, options: { collector?: AmazonSearchCollector; collectLimiter?: RequestHandler } = {}): void {
  app.get("/api/keywords", (request, response) => {
    const context = requireSessionContext(request);
    response.json(store.listKeywords({ orgId: context.organization.id }));
  });

  app.post("/api/keywords", asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const data = validateBody(keywordInputSchema, request.body);
    response.status(201).json(
      store.createKeyword({
        orgId: context.organization.id,
        keyword: data.keyword,
        marketplace: data.marketplace,
        priority: data.priority ?? "C",
        zipCode: data.zipCode ?? null,
        language: data.language ?? "en_US",
        categoryTag: data.categoryTag ?? null,
        crawlPages: data.crawlPages ?? 3,
        status: data.status === "disabled" ? "disabled" : "enabled"
      })
    );
  }));

  app.get("/api/keywords/rank-matrix", asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const query = validateQuery(keywordRankMatrixQuerySchema, request.query);
    response.json(store.getKeywordRankMatrix(context.organization.id, query.date ?? isoDate()));
  }));

  const updateKeywordHandler = asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const id = validateIdParam(request.params.id);
    if (!store.getKeyword(id, context.organization.id)) {
      response.status(404).json({ message: "Keyword not found" });
      return;
    }
    const data = validateBody(keywordPatchSchema, request.body);
    response.json(
      store.updateKeyword(id, {
        keyword: data.keyword,
        marketplace: data.marketplace,
        priority: data.priority,
        zipCode: data.zipCode,
        language: data.language,
        categoryTag: data.categoryTag,
        crawlPages: data.crawlPages,
        status: data.status
      }, context.organization.id)
    );
  });

  app.patch("/api/keywords/:id", updateKeywordHandler);
  app.put("/api/keywords/:id", updateKeywordHandler);

  app.delete("/api/keywords/:id", asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const id = validateIdParam(request.params.id);
    if (!store.getKeyword(id, context.organization.id)) {
      response.status(404).json({ message: "Keyword not found" });
      return;
    }
    store.deleteKeyword(id, context.organization.id);
    response.status(204).end();
  }));

  const keywordDetailHandler = asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const id = validateIdParam(request.params.id);
    const detail = store.getKeywordDetail(id, getDate(request), context.organization.id);
    if (!detail.keyword) {
      response.status(404).json({ message: "Keyword not found" });
      return;
    }
    response.json(detail);
  });

  app.get("/api/keywords/:id/detail", keywordDetailHandler);
  app.get("/api/keywords/:id/history", keywordDetailHandler);

  /**
   * Market size over time: the per-page result header ("1-16 of over 20,000
   * results") captured by every collection, aggregated to one point per day.
   */
  app.get("/api/keywords/:id/market-size", asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const id = validateIdParam(request.params.id);
    if (!store.getKeyword(id, context.organization.id)) {
      response.status(404).json({ message: "Keyword not found" });
      return;
    }
    const days = Math.min(180, Math.max(1, optionalNumber(request.query.days) ?? 30));
    const endDate = getDate(request) ?? isoDate();
    const startDate = shiftIsoDate(endDate, -(days - 1));
    const summaries = store.listKeywordSerpSummaries({ keywordId: id, startDate, endDate, limit: 1000 });
    const points = aggregateMarketSizePoints(summaries);
    const response_: KeywordMarketSizeResponse = {
      keywordId: id,
      points,
      changeRate: marketSizeChangeRate(points),
      competition: store.listKeywordCompetition(id, startDate, endDate)
    };
    response.json(response_);
  }));

  const collectGuard: RequestHandler[] = options.collectLimiter ? [options.collectLimiter] : [];

  app.post("/api/collect/run", ...collectGuard, asyncHandler(async (request, response) => {
    const context = requireSessionContext(request);
    const date = resolveCollectionDate(
      optionalString(request.body?.date),
      optionalBoolean(request.body?.confirmHistoricalDate) ?? false
    );
    const forceRefresh = optionalBoolean(request.body?.forceRefresh) ?? false;
    if (request.body?.keywordId) {
      const keywordId = Number(request.body.keywordId);
      const keyword = store.getKeyword(keywordId, context.organization.id);
      if (!keyword) {
        response.status(404).json({ message: "Keyword not found" });
        return;
      }
      const job = store.pushJob("keyword", keywordId, date, context.organization.id, { forceRefresh });
      console.log(`[${ts()}] [API] Collect requested: keyword_id=${job.targetId}, date=${date}, job_id=${job.id}`);
      response.status(202).json(job);
      return;
    }
    const keywords = sortKeywordsByPriority(
      store.listKeywords({ orgId: context.organization.id, status: "enabled" })
    );
    const jobs = store.pushJobs("keyword", keywords, date, { forceRefresh });
    console.log(`[${ts()}] [API] Collect all requested: ${jobs.length} keyword jobs queued, date=${date}`);
    response.status(202).json(jobs);
  }));

  app.get("/api/snapshots", (request, response) => {
    const context = requireSessionContext(request);
    response.json(
      store.listSnapshots({
        orgId: context.organization.id,
        date: optionalString(request.query.date),
        keywordId: optionalNumber(request.query.keywordId),
        keyword: optionalString(request.query.keyword),
        limit: optionalNumber(request.query.limit),
        offset: optionalNumber(request.query.offset)
      })
    );
  });
}

/** Shift an ISO date (YYYY-MM-DD) by whole days without pulling in a date lib. */
function shiftIsoDate(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/**
 * One point per date: prefer the page-1 header (it carries the total), fall back
 * to any page that printed a total, and always count how many pages were captured.
 */
function aggregateMarketSizePoints(summaries: KeywordSerpSummary[]): KeywordMarketSizePoint[] {
  const byDate = new Map<string, { totals: Array<number | null>; perPage: number | null; pages: number }>();
  for (const summary of summaries) {
    const entry = byDate.get(summary.snapshotDate) ?? { totals: [], perPage: null, pages: 0 };
    entry.pages += 1;
    const total = summary.resultTotal ?? null;
    if (total !== null && (entry.totals.length === 0 || entry.totals[0] === null)) {
      entry.totals.unshift(total);
    } else if (total !== null) {
      entry.totals.push(total);
    } else if (entry.totals.length === 0) {
      entry.totals.push(null);
    }
    if (entry.perPage === null && summary.resultsPerPage !== null) {
      entry.perPage = summary.resultsPerPage;
    }
    byDate.set(summary.snapshotDate, entry);
  }
  return [...byDate.entries()]
    .map(([date, entry]) => ({
      date,
      total: entry.totals.find((value) => value !== null) ?? null,
      perPage: entry.perPage,
      pages: entry.pages
    }))
    .sort((left, right) => left.date.localeCompare(right.date));
}

function marketSizeChangeRate(points: KeywordMarketSizePoint[]): number | null {
  const known = points.filter((point) => typeof point.total === "number" && point.total > 0);
  if (known.length < 2) return null;
  const first = known[0].total as number;
  const last = known[known.length - 1].total as number;
  return Math.round(((last - first) / first) * 10000) / 10000;
}
