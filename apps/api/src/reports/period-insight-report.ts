import type { InsightEvent, InsightReviewResult, StrategyTag } from "@amazon-monitor/shared";
import {
  attributionTagLabels,
  inferInsightEventStrategyTags,
  insightEventStatusLabels,
  insightReviewResultLabels,
  strategyTagLabels
} from "@amazon-monitor/shared";
import { isoDateOffset } from "../store/date-utils.js";
import type { Store } from "../store.js";
import { escapeMarkdownText } from "./markdown-text.js";

export type InsightReportPeriod = "weekly" | "monthly";

export interface PeriodInsightReportBrand {
  brand: string;
  eventCount: number;
  topScore: number;
  coreRiskCount: number;
  strategyTags: StrategyTag[];
  representativeEventTitle: string;
  suggestedAction: string;
}

export interface PeriodInsightReportSummary {
  totalEvents: number;
  sLevelCount: number;
  aLevelCount: number;
  coreRiskCount: number;
  newBreakoutCount: number;
  reviewDueCount: number;
  overdueReviewDueCount: number;
  reviewedCount: number;
  confirmedCount: number;
  revertedCount: number;
}

export interface PeriodInsightReport {
  period: InsightReportPeriod;
  startDate: string;
  endDate: string;
  days: number;
  summary: PeriodInsightReportSummary;
  topEvents: InsightEvent[];
  topBrands: PeriodInsightReportBrand[];
  reviewDueEvents: InsightEvent[];
  reviewedEvents: InsightEvent[];
  reviewOutcomes: Array<{ result: InsightReviewResult; count: number }>;
  markdown: string;
}

const periodDays: Record<InsightReportPeriod, number> = {
  weekly: 7,
  monthly: 30
};

export function buildPeriodInsightReport(
  store: Store,
  input: { endDate: string; period: InsightReportPeriod; orgId?: number }
): PeriodInsightReport {
  const orgId = input.orgId ?? 1;
  const days = periodDays[input.period];
  const dates = dateWindow(input.endDate, days);
  const startDate = dates[0] ?? input.endDate;
  const insightEvents = uniqueById(dates.flatMap((date) => store.listInsightEvents({ orgId, date, limit: 1000 })));
  const candidates = uniqueById([...insightEvents, ...store.listInsightEvents({ orgId, limit: 1000 })]);
  const reviewDueEvents = store.listReviewDueEvents(input.endDate, { orgId, limit: 1000 });
  const reviewedEvents = candidates
    .filter(
      (event) => event.reviewResult !== null && event.updatedAt.slice(0, 10) >= startDate && event.updatedAt.slice(0, 10) <= input.endDate
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.scoreTotal - left.scoreTotal);
  const summary = buildSummary(insightEvents, reviewDueEvents, reviewedEvents, input.endDate);
  const topEvents = [...insightEvents]
    .sort((left, right) => right.scoreTotal - left.scoreTotal || left.eventTitle.localeCompare(right.eventTitle))
    .slice(0, 10);
  const topBrands = buildTopBrands(insightEvents).slice(0, 10);
  const reviewOutcomes = buildReviewOutcomes(reviewedEvents);
  return {
    period: input.period,
    startDate,
    endDate: input.endDate,
    days,
    summary,
    topEvents,
    topBrands,
    reviewDueEvents: reviewDueEvents.slice(0, 20),
    reviewedEvents: reviewedEvents.slice(0, 20),
    reviewOutcomes,
    markdown: buildMarkdown({
      period: input.period,
      startDate,
      endDate: input.endDate,
      summary,
      insightEvents,
      topEvents,
      topBrands,
      reviewOutcomes,
      reviewDueEvents,
      reviewedEvents
    })
  };
}

function buildSummary(
  insightEvents: InsightEvent[],
  reviewDueEvents: InsightEvent[],
  reviewedEvents: InsightEvent[],
  endDate: string
): PeriodInsightReportSummary {
  return {
    totalEvents: insightEvents.length,
    sLevelCount: insightEvents.filter((event) => event.scoreLevel === "S").length,
    aLevelCount: insightEvents.filter((event) => event.scoreLevel === "A").length,
    coreRiskCount: insightEvents.filter((event) => event.eventType === "CORE_COMPETITOR_RISK").length,
    newBreakoutCount: insightEvents.filter((event) => event.eventType === "NEW_PRODUCT_BREAKOUT").length,
    reviewDueCount: reviewDueEvents.length,
    overdueReviewDueCount: reviewDueEvents.filter((event) => event.reviewDueDate !== null && event.reviewDueDate < endDate).length,
    reviewedCount: reviewedEvents.length,
    confirmedCount: reviewedEvents.filter((event) => event.reviewResult === "CONFIRMED").length,
    revertedCount: reviewedEvents.filter((event) => event.reviewResult === "REVERTED").length
  };
}

function buildTopBrands(events: InsightEvent[]): PeriodInsightReportBrand[] {
  const byBrand = new Map<string, InsightEvent[]>();
  for (const event of events) {
    const brand = event.brand?.trim();
    if (!brand) {
      continue;
    }
    const current = byBrand.get(brand);
    if (current) {
      current.push(event);
    } else {
      byBrand.set(brand, [event]);
    }
  }
  return [...byBrand.entries()]
    .map(([brand, brandEvents]) => {
      const sorted = [...brandEvents].sort((left, right) => right.scoreTotal - left.scoreTotal);
      const representative = sorted[0];
      return {
        brand,
        eventCount: brandEvents.length,
        topScore: representative?.scoreTotal ?? 0,
        coreRiskCount: brandEvents.filter((event) => event.eventType === "CORE_COMPETITOR_RISK").length,
        strategyTags: [...new Set(brandEvents.flatMap(inferInsightEventStrategyTags))],
        representativeEventTitle: representative?.eventTitle ?? "",
        suggestedAction: representative?.suggestedAction ?? ""
      };
    })
    .sort((left, right) => right.topScore - left.topScore || right.eventCount - left.eventCount);
}

function buildReviewOutcomes(events: InsightEvent[]): Array<{ result: InsightReviewResult; count: number }> {
  const counts = new Map<InsightReviewResult, number>();
  for (const event of events) {
    if (event.reviewResult) {
      counts.set(event.reviewResult, (counts.get(event.reviewResult) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([result, count]) => ({ result, count }))
    .sort((left, right) => right.count - left.count || left.result.localeCompare(right.result));
}

function buildMarkdown(input: {
  period: InsightReportPeriod;
  startDate: string;
  endDate: string;
  summary: PeriodInsightReportSummary;
  insightEvents: InsightEvent[];
  topEvents: InsightEvent[];
  topBrands: PeriodInsightReportBrand[];
  reviewOutcomes: Array<{ result: InsightReviewResult; count: number }>;
  reviewDueEvents: InsightEvent[];
  reviewedEvents: InsightEvent[];
}): string {
  const periodLabel = input.period === "weekly" ? "Weekly" : "Monthly";
  const newBreakouts = selectNewBreakouts(input.insightEvents);
  const priceWarEvents = selectPriceWarEvents(input.insightEvents);
  const coreThreats = selectCoreThreatEvents(input.insightEvents);
  const categoryStructures = buildCategoryStructureRows(input.insightEvents);
  return [
    `# ${periodLabel} Insight Report (${input.startDate} to ${input.endDate})`,
    "",
    "## Summary",
    `- Total insight events: ${input.summary.totalEvents}`,
    `- S/A opportunities: ${input.summary.sLevelCount}/${input.summary.aLevelCount}`,
    `- Core competitor risks: ${input.summary.coreRiskCount}`,
    `- New-product breakouts: ${input.summary.newBreakoutCount}`,
    `- Review due / reviewed: ${input.summary.reviewDueCount}/${input.summary.reviewedCount}`,
    `- Overdue review backlog: ${input.summary.overdueReviewDueCount}`,
    "",
    "## Highest Priority Events",
    ...formatEventBullets(input.topEvents, "No insight events in this period."),
    "",
    "## Brand Strategy Signals",
    ...formatBrandBullets(input.topBrands, "No brand-level evidence in this period."),
    "",
    `## ${periodLabel} Brand Tactic Summary`,
    ...formatBrandTacticBullets(input.topBrands, "No brand tactic evidence in this period."),
    "",
    `## ${periodLabel} New-Product Breakout Summary`,
    ...formatEventBullets(newBreakouts, "No new-product breakout evidence in this period."),
    "",
    `## ${periodLabel} Price War Summary`,
    ...formatEventBullets(priceWarEvents, "No price-war evidence in this period."),
    "",
    `## ${periodLabel} Core Competitor Threat Summary`,
    ...formatEventBullets(coreThreats, "No core-competitor threat evidence in this period."),
    "",
    `## ${input.period === "monthly" ? "Monthly Category Structure Change Summary" : "Category Structure Signals"}`,
    ...formatCategoryStructureBullets(categoryStructures, "No category-structure evidence in this period."),
    "",
    "## Review Outcomes",
    ...formatReviewOutcomeBullets(input.reviewOutcomes),
    "",
    "## Review Queue Backlog",
    ...formatReviewDueBullets(input.reviewDueEvents.slice(0, 10), "No review-due events by the report date."),
    "",
    "## Completed Reviews",
    ...formatReviewedBullets(input.reviewedEvents.slice(0, 10))
  ].join("\n");
}

function selectNewBreakouts(events: InsightEvent[]): InsightEvent[] {
  return topEvidenceEvents(events.filter((event) => (
    event.eventType === "NEW_PRODUCT_BREAKOUT"
    || event.attributionTags.includes("NEW_PRODUCT_PUSH")
    || inferInsightEventStrategyTags(event).includes("NEW_PRODUCT_MATRIX")
  )));
}

function selectPriceWarEvents(events: InsightEvent[]): InsightEvent[] {
  return topEvidenceEvents(events.filter((event) => (
    event.eventType === "PRICE_DROP"
    || event.eventType === "PRICE_NEW_LOW"
    || event.attributionTags.includes("PRICE_DRIVEN")
    || inferInsightEventStrategyTags(event).includes("LOW_PRICE_RANKING")
  )));
}

function selectCoreThreatEvents(events: InsightEvent[]): InsightEvent[] {
  return topEvidenceEvents(events.filter((event) => (
    event.eventType === "CORE_COMPETITOR_RISK"
    || inferInsightEventStrategyTags(event).includes("HIGH_THREAT_CORE")
    || (event.evidence.isCoreCompetitor === true && (event.evidence.currentRank ?? Number.POSITIVE_INFINITY) <= 50)
  )));
}

function topEvidenceEvents(events: InsightEvent[], limit = 5): InsightEvent[] {
  return [...events]
    .sort((left, right) => right.scoreTotal - left.scoreTotal || left.eventTitle.localeCompare(right.eventTitle))
    .slice(0, limit);
}

interface CategoryStructureRow {
  categoryName: string;
  eventCount: number;
  brandCount: number;
  topBrand: string;
  topBrandEventCount: number;
  topScore: number;
}

function buildCategoryStructureRows(events: InsightEvent[]): CategoryStructureRow[] {
  const byCategory = new Map<string, InsightEvent[]>();
  for (const event of events) {
    const categoryName = event.evidence.categoryName?.trim() || `Category ${event.categoryId ?? "unknown"}`;
    const current = byCategory.get(categoryName);
    if (current) {
      current.push(event);
    } else {
      byCategory.set(categoryName, [event]);
    }
  }
  return [...byCategory.entries()]
    .map(([categoryName, categoryEvents]) => {
      const brandCounts = new Map<string, number>();
      for (const event of categoryEvents) {
        const brand = event.brand?.trim();
        if (brand) {
          brandCounts.set(brand, (brandCounts.get(brand) ?? 0) + 1);
        }
      }
      const topBrand = [...brandCounts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0] ?? null;
      return {
        categoryName,
        eventCount: categoryEvents.length,
        brandCount: brandCounts.size,
        topBrand: topBrand?.[0] ?? "No brand",
        topBrandEventCount: topBrand?.[1] ?? 0,
        topScore: Math.max(...categoryEvents.map((event) => event.scoreTotal), 0)
      };
    })
    .sort((left, right) => right.eventCount - left.eventCount || right.topScore - left.topScore)
    .slice(0, 6);
}

/** Sanitises collected values only; internal labels/enums stay readable in the source. */
type ReportTextSanitizer = (value: string) => string;

const rawText: ReportTextSanitizer = (value) => value;

function formatEventBullets(events: InsightEvent[], emptyText: string): string[] {
  if (events.length === 0) {
    return [`- ${emptyText}`];
  }
  return events.map((event, index) => `${index + 1}. ${formatEventLine(event, escapeMarkdownText)}`);
}

function formatReviewDueBullets(events: InsightEvent[], emptyText: string): string[] {
  if (events.length === 0) {
    return [`- ${emptyText}`];
  }
  return events.map((event, index) => (
    `${index + 1}. Due ${event.reviewDueDate ?? "-"}: ${formatEventLine(event, escapeMarkdownText)}`
  ));
}

function formatBrandBullets(brands: PeriodInsightReportBrand[], emptyText: string): string[] {
  if (brands.length === 0) {
    return [`- ${emptyText}`];
  }
  return brands.map((brand, index) => {
    const tags = brand.strategyTags.map((tag) => strategyTagLabels[tag]).join(", ") || "No strategy tags";
    return `${index + 1}. ${escapeMarkdownText(brand.brand)}: ${brand.eventCount} events, top score ${brand.topScore}, tags ${tags}. ${escapeMarkdownText(brand.suggestedAction)}`;
  });
}

function formatBrandTacticBullets(brands: PeriodInsightReportBrand[], emptyText: string): string[] {
  if (brands.length === 0) {
    return [`- ${emptyText}`];
  }
  return brands.slice(0, 6).map((brand, index) => {
    const tags = brand.strategyTags.map((tag) => strategyTagLabels[tag]).join(", ") || "No strategy tags";
    const coreText = brand.coreRiskCount > 0 ? `, core risks ${brand.coreRiskCount}` : "";
    const representative = escapeMarkdownText(brand.representativeEventTitle || "No representative event");
    return `${index + 1}. ${escapeMarkdownText(brand.brand)}: ${brand.eventCount} events${coreText}, tactic tags ${tags}. Representative: ${representative}.`;
  });
}

function formatCategoryStructureBullets(rows: CategoryStructureRow[], emptyText: string): string[] {
  if (rows.length === 0) {
    return [`- ${emptyText}`];
  }
  return rows.map((row, index) => (
    `${index + 1}. ${escapeMarkdownText(row.categoryName)}: ${row.eventCount} events, ${row.brandCount} active brands, `
    + `top brand ${escapeMarkdownText(row.topBrand)} (${row.topBrandEventCount} events), top score ${row.topScore}.`
  ));
}

function formatReviewOutcomeBullets(outcomes: Array<{ result: InsightReviewResult; count: number }>): string[] {
  if (outcomes.length === 0) {
    return ["- No completed reviews in this period."];
  }
  return outcomes.map((outcome) => `- ${insightReviewResultLabels[outcome.result]}: ${outcome.count}`);
}

function formatReviewedBullets(events: InsightEvent[]): string[] {
  if (events.length === 0) {
    return ["- No completed reviews in this period."];
  }
  return events.map((event, index) => {
    const result = event.reviewResult ? insightReviewResultLabels[event.reviewResult] : "No review result";
    return `${index + 1}. ${formatTarget(event, escapeMarkdownText)} ${event.eventType}: ${result}${formatAssignee(event)}. ${escapeMarkdownText(event.userNote ?? "No review note.")}`;
  });
}

function formatEventLine(event: InsightEvent, sanitize: ReportTextSanitizer = rawText): string {
  const tags = formatAttributionTags(event.attributionTags, " + ");
  return `${formatTarget(event, sanitize)} ${event.eventType}: score ${event.scoreTotal}, status ${insightEventStatusLabels[event.status]}${formatAssignee(event)}, attribution ${tags}. ${sanitize(event.suggestedAction)}`;
}

function formatAttributionTags(tags: InsightEvent["attributionTags"], separator: string): string {
  const displayTags: InsightEvent["attributionTags"] = tags.length > 0 ? tags : ["NO_CLEAR_DRIVER"];
  return displayTags.map((tag) => attributionTagLabels[tag]).join(separator);
}

function formatTarget(event: InsightEvent, sanitize: ReportTextSanitizer = rawText): string {
  return sanitize([event.brand, event.asin].filter(Boolean).join(" ") || event.brand || event.asin || "Brand-level event");
}

function uniqueById(events: InsightEvent[]): InsightEvent[] {
  const byId = new Map<string, InsightEvent>();
  for (const event of events) {
    byId.set(event.id, event);
  }
  return [...byId.values()];
}

function dateWindow(endDate: string, days: number): string[] {
  return Array.from({ length: days }, (_value, index) => isoDateOffset(endDate, index - days + 1));
}

function formatAssignee(event: InsightEvent): string {
  return event.assignee ? `, owner ${event.assignee}` : "";
}
