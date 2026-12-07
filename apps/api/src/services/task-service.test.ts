import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { InsightEvent } from "@amazon-monitor/shared";
import { createStore, initSchema } from "../store.js";
import { createTaskFromEvent, eventBaselineMetrics, inferTaskTypeFromEventType } from "./task-service.js";

describe("task service event mapping", () => {
  it.each([
    ["INVENTORY_STOCKOUT_RISK", "inventory"],
    ["ADS_ACOS_SPIKE", "ad"],
    ["REVIEW_NEGATIVE_CLUSTER", "review"],
    ["LISTING_HEALTH_LOW", "listing"],
    ["KEYWORD_PAGE_DROP", "keyword"],
    ["OWNED_RATING_DROP", "review"]
  ] as const)("maps %s to %s tasks", (eventType, taskType) => {
    expect(inferTaskTypeFromEventType(eventType)).toBe(taskType);
  });

  it("preserves event context, review deadline and only known baseline metrics", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const event = sampleEvent();
      store.upsertInsightEvent(event);
      const task = createTaskFromEvent(store, event, { orgId: 1 });
      expect(task).toMatchObject({
        relatedKeyword: "ice maker",
        relatedAsin: "B0TEST0001",
        relatedBrand: "Acme",
        dueDate: "2026-12-15",
        taskType: "keyword",
        priority: "P1"
      });
      expect(JSON.parse(task.resultBeforeJson ?? "[]")).toEqual([
        { label: "当前排名", value: "18", unit: "名" },
        { label: "ACOS", value: "0.25" }
      ]);
      expect(store.listTasksForEvent(event.id, 1).map((item) => item.id)).toEqual([task.id]);
    } finally {
      db.close();
    }
  });

  it("does not manufacture baseline evidence for fields the event never observed", () => {
    expect(eventBaselineMetrics({ ...sampleEvent(), evidence: { marketplace: "amazon.com", evidenceItems: [] } })).toEqual([]);
  });
});

function sampleEvent(): InsightEvent {
  return {
    id: "event-keyword-1",
    orgId: 1,
    eventDate: "2026-12-07",
    asin: "B0TEST0001",
    brand: "Acme",
    categoryId: null,
    keywordId: null,
    eventType: "KEYWORD_PAGE_DROP",
    eventLevel: "P1",
    eventTitle: "核心词排名变化",
    eventSummary: "核心词排名需要跟进",
    attributionTags: [],
    evidence: {
      marketplace: "amazon.com",
      keyword: "ice maker",
      currentRank: 18,
      acos: 0.25,
      evidenceItems: ["rank=18"]
    },
    scoreTotal: 80,
    scoreLevel: "A",
    scoreBreakdown: { rankingScore: 20, productScore: 20, promoScore: 20, brandScore: 10, riskScore: 10, reasons: [] },
    suggestedAction: "检查关键词覆盖",
    status: "TODO",
    assignee: null,
    reviewDueDate: "2026-12-15",
    reviewResult: null,
    userNote: null,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z"
  };
}
