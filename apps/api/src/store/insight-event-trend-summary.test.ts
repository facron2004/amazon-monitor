import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type {
  InsightEvent,
  InsightEventInput,
  InsightEventListParams,
  InsightEventTrendPoint
} from "@amazon-monitor/shared";
import { createStore, initSchema, type Store } from "../store.js";

/** The row-mapping contract this aggregation has to reproduce field for field. */
function legacySummarize(date: string, events: InsightEvent[], reviewDueCount: number): InsightEventTrendPoint {
  const openCount = events.filter((event) => event.status === "TODO"
    || event.status === "WATCHING"
    || event.status === "REVIEW_PENDING").length;
  const reviewed = events.filter((event) => event.reviewResult !== null);
  return {
    date,
    totalCount: events.length,
    openCount,
    closedCount: events.length - openCount,
    reviewDueCount,
    p0Count: events.filter((event) => event.eventLevel === "P0").length,
    reviewedCount: reviewed.length,
    validatedCount: reviewed.filter((event) => event.reviewResult === "CONFIRMED" || event.reviewResult === "CONTINUING").length
  };
}

type TrendFilters = Omit<InsightEventListParams, "date" | "limit" | "offset">;

function legacyTrend(store: Store, window: string[], filters: TrendFilters): InsightEventTrendPoint[] {
  return window.map((date) => legacySummarize(
    date,
    store.listInsightEvents({ ...filters, date, limit: 0 }),
    store.listReviewDueEvents(date, { ...filters, limit: 0 }).length
  ));
}

function event(overrides: Omit<InsightEventInput, "eventTitle" | "eventSummary" | "evidence" | "attributionTags"
  | "scoreTotal" | "scoreLevel" | "scoreBreakdown" | "suggestedAction"> & { id: string; eventDate: string }): InsightEventInput {
  return {
    brand: "Acme",
    categoryId: 1,
    keywordId: null,
    asin: "B0TREND001",
    eventTitle: "trend sample",
    eventSummary: "trend sample",
    attributionTags: [],
    evidence: { marketplace: "amazon.com", evidenceItems: [] },
    scoreTotal: 60,
    scoreLevel: "B",
    scoreBreakdown: { rankingScore: 0, productScore: 0, promoScore: 0, brandScore: 0, riskScore: 0, reasons: [] },
    suggestedAction: "watch",
    status: "TODO",
    reviewDueDate: null,
    reviewResult: null,
    userNote: null,
    ...overrides
  };
}

const WINDOW = [
  "2026-06-15", "2026-06-16", "2026-06-17", "2026-06-18",
  "2026-06-19", "2026-06-20", "2026-06-21"
];

function seedTrendStore(): { db: DatabaseSync; store: Store; otherOrgId: number } {
  const db = new DatabaseSync(":memory:");
  initSchema(db);
  const store = createStore(db);
  const otherOrg = store.createOrganization({ name: "Other trend org" });
  const events: InsightEventInput[] = [
    // 2026-06-18
    event({ id: "e1", eventDate: "2026-06-18", eventLevel: "P1", eventType: "RANK_SURGE", status: "TODO",
      reviewDueDate: "2026-06-19", categoryId: 1, asin: "B0TRENDA01" }),
    event({ id: "e2", eventDate: "2026-06-18", eventLevel: "P1", eventType: "PRICE_DROP", status: "WATCHING",
      categoryId: 2, asin: "B0TRENDB01", brand: "Igloo", assignee: "alice@example.com" }),
    event({ id: "e3", eventDate: "2026-06-18", eventLevel: "P0", eventType: "RANK_SURGE", status: "TODO",
      categoryId: 1, asin: "B0TRENDA02" }),
    // 2026-06-19
    event({ id: "e4", eventDate: "2026-06-19", eventLevel: "P0", eventType: "NEW_PRODUCT_BREAKOUT", status: "REVIEWED",
      reviewResult: "CONFIRMED", reviewDueDate: "2026-06-20", categoryId: 1, asin: "B0TRENDC01" }),
    // 2026-06-20
    event({ id: "e5", eventDate: "2026-06-20", eventLevel: "P2", eventType: "PRICE_DROP", status: "FOLLOWED",
      reviewResult: "CONTINUING", categoryId: 1, asin: "B0TRENDD01" }),
    event({ id: "e6", eventDate: "2026-06-20", eventLevel: "P0", eventType: "NEW_PRODUCT_BREAKOUT", status: "TODO",
      reviewResult: "FAILED", reviewDueDate: "2026-06-18", categoryId: 2, asin: "B0TRENDE01" }),
    // outside the window: only the review backlog should reach into it
    event({ id: "e7", eventDate: "2026-06-10", eventLevel: "P0", eventType: "RANK_SURGE", status: "TODO",
      reviewDueDate: "2026-06-12", categoryId: 1, asin: "B0TRENDF01" }),
    event({ id: "e8", eventDate: "2026-06-25", eventLevel: "P1", eventType: "RANK_SURGE", status: "REVIEW_PENDING",
      reviewDueDate: "2026-06-20", categoryId: 1, asin: "B0TRENDG01" }),
    // other organization
    event({ id: "e9", eventDate: "2026-06-18", eventLevel: "P0", eventType: "RANK_SURGE", status: "TODO",
      reviewDueDate: "2026-06-19", orgId: otherOrg.id, asin: "B0TRENDH01" })
  ];
  store.upsertInsightEvents(events);
  return { db, store, otherOrgId: otherOrg.id };
}

describe("summarizeInsightEventTrend", () => {
  it("matches the row-mapping summary for every filter the SQL path accepts", () => {
    const { db, store } = seedTrendStore();
    try {
      const filters: TrendFilters[] = [
        {},
        { level: "P0" },
        { status: "TODO" },
        { eventType: "RANK_SURGE" },
        { reviewResult: "CONFIRMED" },
        { categoryId: 2 },
        { brand: "Igloo" },
        { assignee: "alice@example.com" },
        { unassignedOnly: true },
        { newBreakoutOnly: true }
      ];
      for (const filter of filters) {
        const scoped = { ...filter, orgId: 1 };
        expect(store.summarizeInsightEventTrend(WINDOW, scoped)).toEqual(legacyTrend(store, WINDOW, scoped));
      }
    } finally {
      db.close();
    }
  });

  it("keeps the daily counters and the cumulative review backlog of the row path", () => {
    const { db, store } = seedTrendStore();
    try {
      expect(store.summarizeInsightEventTrend(WINDOW, { orgId: 1 })).toEqual([
        { date: "2026-06-15", totalCount: 0, openCount: 0, closedCount: 0, reviewDueCount: 1, p0Count: 0, reviewedCount: 0, validatedCount: 0 },
        { date: "2026-06-16", totalCount: 0, openCount: 0, closedCount: 0, reviewDueCount: 1, p0Count: 0, reviewedCount: 0, validatedCount: 0 },
        { date: "2026-06-17", totalCount: 0, openCount: 0, closedCount: 0, reviewDueCount: 1, p0Count: 0, reviewedCount: 0, validatedCount: 0 },
        { date: "2026-06-18", totalCount: 3, openCount: 3, closedCount: 0, reviewDueCount: 2, p0Count: 1, reviewedCount: 0, validatedCount: 0 },
        { date: "2026-06-19", totalCount: 1, openCount: 0, closedCount: 1, reviewDueCount: 3, p0Count: 1, reviewedCount: 1, validatedCount: 1 },
        { date: "2026-06-20", totalCount: 2, openCount: 1, closedCount: 1, reviewDueCount: 4, p0Count: 1, reviewedCount: 2, validatedCount: 1 },
        { date: "2026-06-21", totalCount: 0, openCount: 0, closedCount: 0, reviewDueCount: 4, p0Count: 0, reviewedCount: 0, validatedCount: 0 }
      ]);
    } finally {
      db.close();
    }
  });

  it("isolates organizations and tolerates empty windows", () => {
    const { db, store, otherOrgId } = seedTrendStore();
    try {
      expect(store.summarizeInsightEventTrend(WINDOW, { orgId: otherOrgId }).map((point) => point.totalCount))
        .toEqual([0, 0, 0, 1, 0, 0, 0]);
      expect(store.summarizeInsightEventTrend([], { orgId: 1 })).toEqual([]);
      expect(store.summarizeInsightEventTrend(["2025-01-01"], { orgId: 1 })).toEqual([
        { date: "2025-01-01", totalCount: 0, openCount: 0, closedCount: 0, reviewDueCount: 0, p0Count: 0, reviewedCount: 0, validatedCount: 0 }
      ]);
    } finally {
      db.close();
    }
  });
});
