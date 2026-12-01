import type { CategoryMonitor, CategorySignalLog } from "@amazon-monitor/shared";
import { describe, expect, it } from "vitest";
import type { CategoryInsightBuildContext } from "./insight-build-context.js";
import { insightFromSignal } from "./insight-event-generator.js";

const category = {
  id: 7,
  orgId: 1,
  name: "Ice Makers",
  marketplace: "amazon.com",
  categoryUrl: "https://www.amazon.com/Best-Sellers/zgbs/home-garden/1",
  categoryPath: null,
  crawlTopN: 100,
  status: "enabled"
} as CategoryMonitor;

function context(): CategoryInsightBuildContext {
  return {
    date: "2026-12-03",
    category,
    keyword: null,
    brandByName: new Map(),
    brandTop100ShareChangeByName: new Map(),
    coreCompetitorRising3DaysByAsin: new Set(),
    competitorsByAsin: new Map(),
    watchByAsin: new Map(),
    medianReviewChange: null
  };
}

const signal: CategorySignalLog = {
  signalDate: "2026-12-03",
  categoryId: 7,
  categoryName: "Ice Makers",
  marketplace: "amazon.com",
  signalType: "brand_concentration_surge",
  alertLevel: "high",
  asin: null,
  brand: null,
  title: null,
  rank: null,
  previousRank: null,
  price: null,
  previousPrice: null,
  content: "Top20 品牌集中度 CR3 50%（前一日 15%，+35pt）：头部品牌正在挤压货架"
};

describe("insightFromSignal structure signals", () => {
  it("maps a page-level concentration signal to an action-center event", () => {
    const event = insightFromSignal(context(), signal);
    expect(event).toMatchObject({
      eventType: "BRAND_CONCENTRATION_SURGE",
      asin: null,
      categoryId: 7,
      keywordId: null
    });
    expect(JSON.stringify(event)).toContain("CR3 50%");
    expect(JSON.stringify(event)).toContain("货架占位");
  });
});
