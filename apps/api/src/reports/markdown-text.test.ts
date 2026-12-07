import { DatabaseSync } from "node:sqlite";
import type { InsightEvent, InsightEventInput } from "@amazon-monitor/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";
import { buildInsightTextSections } from "./insight-report.js";
import { buildPeriodInsightReport } from "./period-insight-report.js";
import { escapeMarkdownText, escapeMarkdownTextOr } from "./markdown-text.js";

describe("escapeMarkdownText", () => {
  it("collapses every kind of line break so a value cannot start a new Markdown line", () => {
    expect(escapeMarkdownText("Line1\nLine2")).toBe("Line1 Line2");
    expect(escapeMarkdownText("Line1\r\nLine2")).toBe("Line1 Line2");
    expect(escapeMarkdownText("Line1\u2028Line2\u2029Line3")).toBe("Line1 Line2 Line3");
    expect(escapeMarkdownText("  padded \t value  ")).toBe("padded value");
  });

  it("escapes the structural characters that would shear report structure", () => {
    expect(escapeMarkdownText("ACME | Pro")).toBe(String.raw`ACME \| Pro`);
    expect(escapeMarkdownText("*bold* and _em_ and `code`")).toBe(String.raw`\*bold\* and \_em\_ and \`code\``);
    expect(escapeMarkdownText(String.raw`back\slash`)).toBe(String.raw`back\\slash`);
  });

  it("strips control characters that would break a line", () => {
    expect(escapeMarkdownText("Ice\u0000Maker\u0007")).toBe("Ice Maker");
  });

  it("keeps ordinary product titles readable", () => {
    expect(escapeMarkdownText("Acme Nugget Countertop Ice Maker, 44lbs/24H")).toBe(
      "Acme Nugget Countertop Ice Maker, 44lbs/24H"
    );
    expect(escapeMarkdownTextOr(null)).toBe("-");
    expect(escapeMarkdownTextOr("  ", "未知竞品")).toBe("未知竞品");
  });
});

function hostileEventInput(): InsightEventInput {
  return {
    id: "hostile-event",
    eventDate: "2026-06-30",
    asin: "B000TEST|X",
    brand: "Evil | Brand *Rush*",
    categoryId: 1,
    keywordId: null,
    eventType: "RANK_SURGE",
    eventLevel: "P0",
    eventTitle: "Evil rank surge\n# injected heading",
    eventSummary: "Evidence-backed event summary.",
    attributionTags: ["NO_CLEAR_DRIVER"],
    evidence: {
      marketplace: "amazon.com",
      categoryName: "Ice Makers\n| fake | row |",
      productUrl: "https://www.amazon.com/dp/B000TEST",
      imageUrl: null,
      title: "Acme `code` product",
      currentRank: 12,
      previousRank: 30,
      rankChange: 18,
      priceBefore: null,
      priceAfter: null,
      priceChangeRate: null,
      reviewCountBefore: null,
      reviewCountAfter: null,
      reviewCountChange: null,
      couponBefore: null,
      couponAfter: null,
      dealType: null,
      brandRisingCount: null,
      brandNewEntryCount: null,
      brandTop100Count: null,
      priceLowWindow: null,
      isCoreCompetitor: false,
      strategyTags: [],
      evidenceItems: ["BSR #30 -> #12"]
    },
    scoreTotal: 90,
    scoreLevel: "S",
    scoreBreakdown: {
      rankingScore: 30,
      productScore: 20,
      promoScore: 10,
      brandScore: 20,
      riskScore: 10,
      reasons: ["fixture"]
    },
    suggestedAction: "Review | escalate *now*",
    status: "REVIEW_PENDING",
    reviewDueDate: null,
    reviewResult: null,
    userNote: "note *with* | pipe"
  };
}

function hostileEvent(): InsightEvent {
  return {
    ...hostileEventInput(),
    orgId: 1,
    assignee: "Alice",
    createdAt: "2026-06-30T08:00:00.000Z",
    updatedAt: "2026-06-30T08:00:00.000Z"
  };
}

function containsInjectedHeading(markdown: string): boolean {
  return markdown.split("\n").some((line) => line.trimStart().startsWith("# injected"));
}

describe("collected data cannot reshape a Markdown report", () => {
  it("escapes hostile brand / action values in the daily insight sections", () => {
    const event = hostileEvent();
    const markdown = buildInsightTextSections({
      insightEvents: [event],
      reviewDueEvents: [event],
      reviewedEvents: []
    }).join("\n");

    expect(markdown).toContain(String.raw`Evil \| Brand \*Rush\*`);
    expect(markdown).toContain(String.raw`Review \| escalate \*now\*`);
    expect(containsInjectedHeading(markdown)).toBe(false);
    // The hostile value never appears unescaped, so it cannot shear the list item.
    expect(markdown).not.toContain("Evil | Brand *Rush*");
  });
});

describe("period insight report Markdown", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  it("escapes hostile collected values in the generated report", () => {
    const store = createStore(db);
    store.upsertInsightEvent(hostileEventInput());

    const report = buildPeriodInsightReport(store, { endDate: "2026-06-30", period: "weekly" });

    expect(report.markdown).toContain(String.raw`Evil \| Brand \*Rush\*`);
    expect(report.markdown).toContain(String.raw`Review \| escalate \*now\*`);
    expect(containsInjectedHeading(report.markdown)).toBe(false);
    expect(report.markdown).not.toContain("\n| fake | row |");
  });

  it("leaves benign values untouched so the report stays readable", () => {
    const store = createStore(db);
    store.upsertInsightEvent({ ...hostileEventInput(), brand: "Acme", asin: "B000TEST", suggestedAction: "复核 Listing" });

    const report = buildPeriodInsightReport(store, { endDate: "2026-06-30", period: "weekly" });

    expect(report.markdown).toContain("Acme B000TEST");
    expect(report.markdown).toContain("复核 Listing");
    expect(report.markdown).not.toContain(String.raw`\_`);
  });
});
