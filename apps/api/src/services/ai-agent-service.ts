import type {
  AiActionPriority,
  AiAgentOutput,
  AiDailyBriefResponse,
  AiRecommendedAction,
  InsightEvent,
  OwnedProductListItem,
  Task
} from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import {
  assessDataFreshness,
  guardAgentOutput,
  insightEventFreshnessRecords
} from "./ai-data-freshness.js";
import { normalizeAiActionPriority, validateAiAgentOutput } from "./ai-agent-policy.js";

const DAILY_OPERATOR_MODEL = "deterministic-daily-operator-v2";
const OPEN_TASK_STATUSES: Task["status"][] = ["pending", "in_progress", "awaiting_review"];

interface DailyBriefInput {
  date: string;
  orgId: number;
}

export function generateDailyBrief(store: Store, input: DailyBriefInput): AiDailyBriefResponse {
  const topEvents = store.listTopInsights(input.date, 5, {}, input.orgId);
  const openTasks = store
    .listTasks({ statusIn: OPEN_TASK_STATUSES, limit: 100 })
    .filter((task) => task.orgId === input.orgId);
  const products = store.listProducts({ orgId: input.orgId, status: "active", date: input.date, limit: 100 });
  const highRiskProducts = products
    .filter((product) => product.riskScore.level !== "low")
    .sort((left, right) => right.riskScore.score - left.riskScore.score)
    .slice(0, 5);
  const dataFreshness = assessDataFreshness({
    evidenceDate: input.date,
    records: [
      ...insightEventFreshnessRecords(topEvents),
      ...products.flatMap(productFreshnessRecords)
    ],
    maxAgeHours: 24,
    dataLabel: "每日运营"
  });
  const baseOutput = buildDailyOperatorOutput({
    date: input.date,
    topEvents,
    openTasks,
    highRiskProducts,
    confidence: calculateConfidence(topEvents, products, openTasks)
  });
  const output = guardAgentOutput(baseOutput, dataFreshness, {
    action: "在分配运营工作前，先刷新每日事件与 SKU 指标",
    priority: "P2",
    reason: dataFreshness.warning ?? "每日运营证据尚未就绪。",
    risk: "基于过期或不完整的证据分配工作，可能把运营人员引向错误的 SKU 或问题。",
    needs_human_approval: true
  });
  const validationErrors = validateAiAgentOutput(output);
  const inputContextJson = JSON.stringify({
    date: input.date,
    orgId: input.orgId,
    topEventIds: topEvents.map((event) => event.id),
    openTaskCount: openTasks.length,
    highRiskProductIds: highRiskProducts.map((product) => product.id),
    dataFreshness,
    generatedAt: new Date().toISOString()
  });

  if (validationErrors.length > 0) {
    store.createAiRun({
      orgId: input.orgId,
      agentType: "daily_operator",
      inputContextJson,
      output: null,
      model: DAILY_OPERATOR_MODEL,
      status: "failed",
      errorMessage: validationErrors.join("; ")
    });
    throw Object.assign(new Error(`Invalid AI Agent output: ${validationErrors.join("; ")}`), { statusCode: 500 });
  }

  const run = store.createAiRun({
    orgId: input.orgId,
    agentType: "daily_operator",
    inputContextJson,
    output,
    model: DAILY_OPERATOR_MODEL,
    status: "success",
    tokenUsage: null,
    errorMessage: null
  });
  return { date: input.date, output, run, topEvents };
}

function buildDailyOperatorOutput(input: {
  date: string;
  topEvents: InsightEvent[];
  openTasks: Task[];
  highRiskProducts: OwnedProductListItem[];
  confidence: number;
}): AiAgentOutput {
  const evidence = buildEvidence(input);
  const recommendedActions = [
    ...input.topEvents.map((event) => actionFromEvent(event, input.confidence)),
    ...input.highRiskProducts.map((product) => actionFromProduct(product, input.confidence)),
    ...buildTaskActions(input.openTasks, input.confidence)
  ].slice(0, 5);

  return {
    summary: buildSummary(input),
    evidence,
    impact: buildImpact(input),
    recommended_actions: recommendedActions.length > 0
      ? recommendedActions
      : [fallbackAction(input.confidence)],
    confidence: input.confidence
  };
}

function buildSummary(input: {
  date: string;
  topEvents: InsightEvent[];
  openTasks: Task[];
  highRiskProducts: OwnedProductListItem[];
}): string {
  if (input.topEvents.length === 0 && input.highRiskProducts.length === 0) {
    return `${input.date}: 暂无高优先级洞察事件或 SKU 风险信号。`;
  }
  const p0Count = input.topEvents.filter((event) => event.eventLevel === "P0").length;
  return `${input.date}: ${input.topEvents.length} 条优先洞察信号、${p0Count} 条 P0 信号、${input.highRiskProducts.length} 个 SKU 风险信号、${input.openTasks.length} 个未完成流程任务，需要运营复核。`;
}

function buildImpact(input: {
  topEvents: InsightEvent[];
  openTasks: Task[];
  highRiskProducts: OwnedProductListItem[];
}): string {
  const p0Count = input.topEvents.filter((event) => event.eventLevel === "P0").length;
  const highRiskCount = input.highRiskProducts.filter((product) => product.riskScore.level === "high").length;
  if (p0Count > 0 || highRiskCount > 0) {
    return "若这些事项今天未复核，可能带来收入、排名、库存或竞品应对方面的风险。";
  }
  if (input.topEvents.length > 0 || input.openTasks.length > 0) {
    return "运营跟进有价值，但当前证据未显示需要紧急的自动化动作。";
  }
  return "运营决策的新鲜证据不足；请先刷新数据再行动。";
}

function buildEvidence(input: {
  topEvents: InsightEvent[];
  openTasks: Task[];
  highRiskProducts: OwnedProductListItem[];
}): string[] {
  const evidence: string[] = [];
  for (const event of input.topEvents.slice(0, 5)) {
    evidence.push(`${event.eventLevel} ${event.eventType}：${event.eventTitle}（得分 ${event.scoreTotal}）`);
  }
  for (const product of input.highRiskProducts.slice(0, 3)) {
    evidence.push(`SKU ${product.sku} 风险分 ${product.riskScore.score}：${product.riskScore.reasons[0] ?? "存在风险驱动因素"}`);
  }
  if (input.openTasks.length > 0) {
    evidence.push(`${input.openTasks.length} 个处于待处理/进行中/待复核状态的任务。`);
  }
  if (evidence.length === 0) {
    evidence.push("当日未发现重点洞察事件、未完成任务或高风险 SKU 评分。");
  }
  return evidence;
}

function actionFromEvent(event: InsightEvent, confidence: number): AiRecommendedAction {
  const target = event.asin ?? event.brand ?? event.eventTitle;
  return {
    action: event.suggestedAction || `复核 ${target} 的信号`,
    priority: normalizeAiActionPriority(event.eventLevel, confidence),
    reason: event.eventSummary || event.eventTitle,
    risk: event.eventLevel === "P0"
      ? "高优先级信号可能影响排名、定价或竞品应对。"
      : "信号可能存在噪声，采取动作前请先核实证据。",
    needs_human_approval: true
  };
}

function actionFromProduct(product: OwnedProductListItem, confidence: number): AiRecommendedAction {
  const requestedPriority: AiActionPriority = product.riskScore.level === "high" ? "P0" : "P1";
  return {
    action: `复核 SKU ${product.sku}（${product.asin}）的风险驱动因素`,
    priority: normalizeAiActionPriority(requestedPriority, confidence),
    reason: product.riskScore.reasons[0] ?? `风险分为 ${product.riskScore.score}。`,
    risk: "SKU 级指标波动可能影响销量、库存、广告或自然排名。",
    needs_human_approval: true
  };
}

function buildTaskActions(openTasks: Task[], confidence: number): AiRecommendedAction[] {
  const p0Tasks = openTasks.filter((task) => task.priority === "P0");
  if (p0Tasks.length === 0) return [];
  return [{
    action: `复核 ${p0Tasks.length} 个未完成的 P0 流程任务`,
    priority: normalizeAiActionPriority("P0", confidence),
    reason: "已存在未完成的 P0 任务，新增运营工作前应先核对清理。",
    risk: "重复或过期任务会分散运营注意力。",
    needs_human_approval: true
  }];
}

function fallbackAction(confidence: number): AiRecommendedAction {
  return {
    action: "先刷新采集数据并生成洞察事件，再采取运营动作",
    priority: normalizeAiActionPriority("P2", confidence),
    reason: "Agent 缺少足够证据，无法给出具体的 SKU、Listing、广告或竞品动作建议。",
    risk: "在缺少新鲜证据时行动，可能产生噪声或有害的流程任务。",
    needs_human_approval: true
  };
}

function calculateConfidence(
  topEvents: InsightEvent[],
  products: OwnedProductListItem[],
  openTasks: Task[]
): number {
  let score = 0.35;
  if (topEvents.length > 0) score += 0.25;
  if (topEvents.some((event) => event.scoreTotal >= 80)) score += 0.1;
  if (products.some(hasOperationalEvidence)) score += 0.15;
  if (openTasks.length > 0) score += 0.05;
  return Math.min(0.9, Number(score.toFixed(2)));
}

function productFreshnessRecords(product: OwnedProductListItem) {
  return [
    product.latestMetric,
    product.spApiEvidence.sales,
    product.spApiEvidence.inventory
  ].filter((record): record is NonNullable<typeof record> => record !== null);
}

function hasOperationalEvidence(product: OwnedProductListItem): boolean {
  return product.latestMetric !== null
    || product.spApiEvidence.sales !== null
    || product.spApiEvidence.inventory !== null;
}
