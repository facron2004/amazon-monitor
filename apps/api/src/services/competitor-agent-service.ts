import type {
  AiAgentOutput,
  AiCompetitorAnalysisResponse,
  AiRecommendedAction,
  InsightEvent,
  InsightEventType
} from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import {
  assessDataFreshness,
  guardAgentOutput,
  insightEventFreshnessRecords
} from "./ai-data-freshness.js";
import { normalizeAiActionPriority, validateAiAgentOutput } from "./ai-agent-policy.js";

const COMPETITOR_ANALYST_MODEL = "deterministic-competitor-analyst-v2";

interface CompetitorAnalysisInput {
  date: string;
  eventId: string;
  orgId: number;
}

export function analyzeCompetitor(store: Store, input: CompetitorAnalysisInput): AiCompetitorAnalysisResponse {
  const event = store.getInsightEvent(input.eventId, input.orgId);
  if (!event) {
    throw Object.assign(new Error("洞察事件不存在"), { statusCode: 404 });
  }

  const relatedEvents = findRelatedEvents(store, event);
  const dataFreshness = assessDataFreshness({
    evidenceDate: event.eventDate,
    records: insightEventFreshnessRecords([event, ...relatedEvents]),
    maxAgeHours: competitorMaxAgeHours(event.eventType),
    dataLabel: "Competitor"
  });
  const baseOutput = buildCompetitorOutput(event, relatedEvents, calculateConfidence(event, relatedEvents));
  const output = guardAgentOutput(baseOutput, dataFreshness, {
    action: `先刷新 ${formatSubject(event)} 的竞品证据，再制定应对方案`,
    priority: "P2",
    reason: dataFreshness.warning ?? "竞品证据尚未就绪。",
    risk: "基于过期证据做出价格、排名或促销应对，可能白白浪费利润和流量。",
    needs_human_approval: true
  });
  const validationErrors = validateAiAgentOutput(output);
  const inputContextJson = JSON.stringify({
    date: input.date,
    orgId: input.orgId,
    eventId: input.eventId,
    eventType: event.eventType,
    eventLevel: event.eventLevel,
    asin: event.asin,
    brand: event.brand,
    relatedEventIds: relatedEvents.map((item) => item.id),
    dataFreshness,
    generatedAt: new Date().toISOString()
  });

  if (validationErrors.length > 0) {
    store.createAiRun({
      orgId: input.orgId,
      agentType: "competitor_analyst",
      inputContextJson,
      output: null,
      model: COMPETITOR_ANALYST_MODEL,
      status: "failed",
      errorMessage: validationErrors.join("; ")
    });
    throw Object.assign(new Error(`Invalid AI Agent output: ${validationErrors.join("; ")}`), { statusCode: 500 });
  }

  const run = store.createAiRun({
    orgId: input.orgId,
    agentType: "competitor_analyst",
    inputContextJson,
    output,
    model: COMPETITOR_ANALYST_MODEL,
    status: "success",
    tokenUsage: null,
    errorMessage: null
  });
  return { date: input.date, eventId: event.id, output, run, event, relatedEvents };
}

function competitorMaxAgeHours(eventType: InsightEventType): number {
  if (isPricingEvent(eventType)) return 3;
  if (isRankingEvent(eventType)) return 6;
  return 24;
}

function findRelatedEvents(store: Store, event: InsightEvent): InsightEvent[] {
  const params = event.asin
    ? { asin: event.asin, limit: 20 }
    : event.brand
      ? { brand: event.brand, limit: 20 }
      : { categoryId: event.categoryId ?? undefined, limit: 20 };

  return store
    .listInsightEvents({ ...params, orgId: event.orgId })
    .filter((item) => item.id !== event.id)
    .slice(0, 5);
}

function buildCompetitorOutput(
  event: InsightEvent,
  relatedEvents: InsightEvent[],
  confidence: number
): AiAgentOutput {
  const actions = [
    actionFromSelectedEvent(event, confidence),
    ...actionsForEventType(event, confidence),
    ...relatedEventActions(event, relatedEvents, confidence)
  ].slice(0, 5);

  return {
    summary: `${formatSubject(event)}: ${event.eventTitle}`,
    evidence: buildEvidence(event, relatedEvents),
    impact: buildImpact(event, relatedEvents),
    recommended_actions: actions,
    confidence
  };
}

function buildEvidence(event: InsightEvent, relatedEvents: InsightEvent[]): string[] {
  const evidence = [
    `${event.eventLevel} ${event.eventType}: 得分 ${event.scoreTotal}/${event.scoreLevel}。`,
    ...event.evidence.evidenceItems.slice(0, 4)
  ];

  if (event.evidence.currentRank != null || event.evidence.previousRank != null) {
    evidence.push(`排名从 ${formatOptionalRank(event.evidence.previousRank)} 变动到 ${formatOptionalRank(event.evidence.currentRank)}。`);
  }
  if (event.evidence.priceBefore != null || event.evidence.priceAfter != null) {
    evidence.push(`价格从 ${formatOptionalNumber(event.evidence.priceBefore)} 变动到 ${formatOptionalNumber(event.evidence.priceAfter)}。`);
  }
  if (event.evidence.reviewCountBefore != null || event.evidence.reviewCountAfter != null) {
    evidence.push(`评论数从 ${formatOptionalNumber(event.evidence.reviewCountBefore)} 变动到 ${formatOptionalNumber(event.evidence.reviewCountAfter)}。`);
  }
  if (relatedEvents.length > 0) {
    evidence.push(`同一 ASIN、品牌或类目下还发现 ${relatedEvents.length} 条相关信号。`);
  }

  return evidence.slice(0, 8);
}

function buildImpact(event: InsightEvent, relatedEvents: InsightEvent[]): string {
  const repeatSignal = relatedEvents.some((item) => item.eventLevel === "P0" || item.eventType === event.eventType);
  const suffix = repeatSignal
    ? " 相关信号表明这并非孤立现象。"
    : " 调整价格、广告或 Listing 操作前，仍需核实当前证据。";

  if (isPricingEvent(event.eventType)) {
    return `竞品价格或促销变动可能对排名、Buy-Box 感知和利润应对决策形成压力。${suffix}`;
  }
  if (isRankingEvent(event.eventType)) {
    return `排名变动可能意味着份额被抢占、对手新品加速起量，或类目防御风险。${suffix}`;
  }
  if (isReviewEvent(event.eventType)) {
    return `评论增长势头会改变转化信任，让低价或更新的竞品更难被挤出。${suffix}`;
  }

  if (event.eventType === "LISTING_CHANGED") {
    return `竞品标题或主图变更可能影响点击率和定位。${suffix}`;
  }
  if (event.eventType === "CORE_COMPETITOR_RISK") {
    return `重点盯防的竞品动向已足够显著，值得在下一步定价或流量决策前由运营复核。${suffix}`;
  }
  return `该信号可能改变竞品监控和后续任务的优先级。${suffix}`;
}

function actionFromSelectedEvent(event: InsightEvent, confidence: number): AiRecommendedAction {
  return {
    action: event.suggestedAction || `复核 ${formatSubject(event)} 的竞品信号`,
    priority: normalizeAiActionPriority(event.eventLevel, confidence),
    reason: event.eventSummary || event.eventTitle,
    risk: event.eventLevel === "P0"
      ? "高优先级竞品动向若未经证据复核，可能引发过度反应。"
      : "未经运营确认前，信号可能存在噪声、过期或仅适用于特定类目。",
    needs_human_approval: true
  };
}

function actionsForEventType(event: InsightEvent, confidence: number): AiRecommendedAction[] {
  if (isPricingEvent(event.eventType)) {
    return [{
      action: `对比 ${formatSubject(event)} 的价格、Coupon 和 Deal 应对方案`,
      priority: normalizeAiActionPriority(event.eventLevel === "P0" ? "P0" : "P1", confidence),
      reason: "所选信号包含价格或促销变动。",
      risk: "盲目跟进竞品可能损害利润，或重置客户的价格预期。",
      needs_human_approval: true
    }];
  }

  if (isRankingEvent(event.eventType)) {
    return [{
      action: `检查 ${formatSubject(event)} 的排名防御手段`,
      priority: normalizeAiActionPriority(event.eventLevel === "P0" ? "P0" : "P1", confidence),
      reason: "所选信号表明自然排名或类目份额发生变动。",
      risk: "未做归因复盘就调整流量、内容或促销，可能把预算花在错误的杠杆上。",
      needs_human_approval: true
    }];
  }

  if (isReviewEvent(event.eventType)) {
    return [{
      action: `对照 ${formatSubject(event)}，复核社会证明差距和买家异议主题`,
      priority: normalizeAiActionPriority("P1", confidence),
      reason: "所选信号包含评论或评分增长势头。",
      risk: "基于少量评论样本就改 Listing 或客服，可能误读买家异议。",
      needs_human_approval: true
    }];
  }

  if (event.eventType === "LISTING_CHANGED") {
    return [{
      action: `将 ${formatSubject(event)} 的标题或主图变更与其后 3 天的排名走势对照观察`,
      priority: normalizeAiActionPriority("P1", confidence),
      reason: "所选信号包含竞品 Listing 内容变更。",
      risk: "没有 CTR 或转化证据就跟风改内容，可能削弱自身定位。",
      needs_human_approval: true
    }];
  }

  return [{
    action: `继续盯防 ${formatSubject(event)}，并刷新竞品证据`,
    priority: normalizeAiActionPriority("P2", confidence),
    reason: "所选信号适合用于监控，但执行前需要二次确认。",
    risk: "过早立任务会给运营队列增加噪声。",
    needs_human_approval: true
  }];
}

function relatedEventActions(
  event: InsightEvent,
  relatedEvents: InsightEvent[],
  confidence: number
): AiRecommendedAction[] {
  const p0Count = relatedEvents.filter((item) => item.eventLevel === "P0").length;
  if (p0Count === 0) return [];
  return [{
    action: `结案前先复核 ${p0Count} 条相关 P0 竞品信号`,
    priority: normalizeAiActionPriority("P1", confidence),
    reason: `${formatSubject(event)} 在当前证据集中存在相关的高优先级事件。`,
    risk: "只看单一事件而不检查相关信号，可能掩盖正在进行的竞品动作模式。",
    needs_human_approval: true
  }];
}

function calculateConfidence(event: InsightEvent, relatedEvents: InsightEvent[]): number {
  let score = 0.4;
  if (event.scoreTotal >= 70) score += 0.15;
  if (event.evidence.evidenceItems.length > 0) score += 0.15;
  if (hasMetricEvidence(event)) score += 0.15;
  if (event.asin !== null || event.brand !== null) score += 0.05;
  if (relatedEvents.length > 0) score += 0.08;
  if (relatedEvents.some((item) => item.eventLevel === "P0")) score += 0.04;
  return Math.min(0.88, Number(score.toFixed(2)));
}

function hasMetricEvidence(event: InsightEvent): boolean {
  const evidence = event.evidence;
  return evidence.currentRank != null
    || evidence.previousRank != null
    || evidence.priceBefore != null
    || evidence.priceAfter != null
    || evidence.reviewCountBefore != null
    || evidence.reviewCountAfter != null
    || evidence.ratingBefore != null
    || evidence.ratingAfter != null
    || (evidence.listingChangedFields?.length ?? 0) > 0
    || evidence.couponAfter != null
    || evidence.dealType != null;
}

function isPricingEvent(eventType: InsightEventType): boolean {
  return eventType.includes("PRICE") || eventType.includes("COUPON") || eventType.includes("DEAL");
}

function isRankingEvent(eventType: InsightEventType): boolean {
  return eventType.includes("RANK")
    || eventType.includes("TOP")
    || eventType.includes("BREAKOUT")
    || eventType.includes("BRAND_MATRIX")
    || eventType === "LOW_REVIEW_HIGH_RANK";
}

function isReviewEvent(eventType: InsightEventType): boolean {
  return eventType.includes("REVIEW") || eventType === "RATING_DROP" || eventType === "LOW_REVIEW_HIGH_RANK";
}


function formatSubject(event: InsightEvent): string {
  return event.asin ?? event.brand ?? event.evidence.categoryName ?? "竞品信号";
}

function formatOptionalRank(value: number | null | undefined): string {
  return value == null ? "n/a" : `#${value}`;
}

function formatOptionalNumber(value: number | null | undefined): string {
  return value == null ? "n/a" : String(value);
}
