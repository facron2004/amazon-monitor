import type {
  AiAgentOutput,
  AiRecommendedAction,
  AiReportType,
  AiReportWriterResponse,
  InsightEvent
} from "@amazon-monitor/shared";
import { appendDailyInsightReportMarkdown, collectDailyInsightReportData } from "../reports/insight-report.js";
import { buildPeriodInsightReport, type InsightReportPeriod, type PeriodInsightReport } from "../reports/period-insight-report.js";
import type { Store } from "../store.js";
import {
  assessDataFreshness,
  guardAgentOutput,
  insightEventFreshnessRecords
} from "./ai-data-freshness.js";
import { normalizeAiActionPriority, validateAiAgentOutput } from "./ai-agent-policy.js";

const REPORT_WRITER_MODEL = "deterministic-report-writer-v2";

interface ReportWriterInput {
  date: string;
  orgId: number;
  reportType: AiReportType;
}

interface ReportEvidence {
  markdown: string;
  sourceEvents: InsightEvent[];
  reviewDueEvents: InsightEvent[];
  reviewedEvents: InsightEvent[];
  summary: {
    totalEvents: number;
    p0Count: number;
    highScoreCount: number;
    reviewDueCount: number;
    reviewedCount: number;
    topBrand: string | null;
  };
}

export function createReportWithAgent(store: Store, input: ReportWriterInput): AiReportWriterResponse {
  const evidence = collectReportEvidence(store, input);
  const endDateEvents = evidence.sourceEvents.filter((event) => event.eventDate === input.date);
  const dataFreshness = assessDataFreshness({
    evidenceDate: input.date,
    records: insightEventFreshnessRecords(endDateEvents),
    maxAgeHours: 24,
    dataLabel: "报告"
  });
  const baseOutput = buildReportWriterOutput(input, evidence, calculateConfidence(evidence));
  const output = guardAgentOutput(baseOutput, dataFreshness, {
    action: "在基于本报告分配工作前，先刷新截止日洞察证据",
    priority: "P2",
    reason: dataFreshness.warning ?? "报告证据尚未就绪。",
    risk: "形式完整的报告可能掩盖过期的源证据，制造虚假紧迫感。",
    needs_human_approval: true
  });
  const validationErrors = validateAiAgentOutput(output);
  const markdown = buildMarkdown(input, evidence, output);
  const inputContextJson = JSON.stringify({
    date: input.date,
    orgId: input.orgId,
    reportType: input.reportType,
    sourceEventIds: evidence.sourceEvents.slice(0, 20).map((event) => event.id),
    reviewDueCount: evidence.reviewDueEvents.length,
    reviewedCount: evidence.reviewedEvents.length,
    dataFreshness,
    generatedAt: new Date().toISOString()
  });

  if (validationErrors.length > 0) {
    store.createAiRun({
      orgId: input.orgId,
      agentType: "report_writer",
      inputContextJson,
      output: null,
      model: REPORT_WRITER_MODEL,
      status: "failed",
      errorMessage: validationErrors.join("; ")
    });
    throw Object.assign(new Error(`Invalid AI Agent output: ${validationErrors.join("; ")}`), { statusCode: 500 });
  }

  const run = store.createAiRun({
    orgId: input.orgId,
    agentType: "report_writer",
    inputContextJson,
    output,
    model: REPORT_WRITER_MODEL,
    status: "success",
    tokenUsage: null,
    errorMessage: null
  });
  return {
    date: input.date,
    reportType: input.reportType,
    markdown,
    output,
    run,
    sourceEventIds: evidence.sourceEvents.slice(0, 20).map((event) => event.id)
  };
}

function collectReportEvidence(store: Store, input: ReportWriterInput): ReportEvidence {
  if (input.reportType === "daily") {
    const dailyData = collectDailyInsightReportData(store, input.date, input.orgId);
  const baseMarkdown = store.getDailyReport(input.date, undefined, input.orgId);
    const markdown = appendDailyInsightReportMarkdown(baseMarkdown, dailyData);
    const sourceEvents = rankEvents(dailyData.insightEvents);
    return {
      markdown,
      sourceEvents,
      reviewDueEvents: dailyData.reviewDueEvents,
      reviewedEvents: dailyData.reviewedEvents,
      summary: buildEvidenceSummary(sourceEvents, dailyData.reviewDueEvents, dailyData.reviewedEvents)
    };
  }

  const periodReport = buildPeriodInsightReport(store, {
    orgId: input.orgId,
    endDate: input.date,
    period: input.reportType as InsightReportPeriod
  });
  const sourceEvents = rankEvents(periodReport.topEvents);
  return {
    markdown: periodReport.markdown,
    sourceEvents,
    reviewDueEvents: periodReport.reviewDueEvents,
    reviewedEvents: periodReport.reviewedEvents,
    summary: buildPeriodSummary(periodReport)
  };
}

function buildReportWriterOutput(
  input: ReportWriterInput,
  evidence: ReportEvidence,
  confidence: number
): AiAgentOutput {
  return {
    summary: `${input.reportType} 报告（${input.date}）：共 ${evidence.summary.totalEvents} 条洞察事件、${evidence.summary.p0Count} 条 P0 信号、${evidence.summary.reviewDueCount} 项待复核。`,
    evidence: buildEvidenceLines(evidence),
    impact: buildImpact(evidence),
    recommended_actions: buildRecommendedActions(evidence, confidence),
    confidence
  };
}

function buildMarkdown(input: ReportWriterInput, evidence: ReportEvidence, output: AiAgentOutput): string {
  return [
    `# ${capitalize(input.reportType)} 运营报告（${input.date}）`,
    "",
    "## 报告撰写摘要",
    output.summary,
    "",
    "## 证据",
    ...output.evidence.map((item) => `- ${item}`),
    "",
    "## 影响",
    output.impact,
    "",
    "## 数据新鲜度",
    ...formatDataFreshness(output),
    "",
    "## 需人工审批的动作",
    ...output.recommended_actions.map((action, index) => (
      `${index + 1}. [${action.priority}] ${action.action}\n   - 原因：${action.reason}\n   - 风险：${action.risk}\n   - 人工审批：必需`
    )),
    "",
    "## 源报告",
    evidence.markdown.trim() || "当日没有可用的源报告内容。"
  ].join("\n");
}

function formatDataFreshness(output: AiAgentOutput): string[] {
  const freshness = output.dataFreshness;
  if (!freshness) return ["- 状态：不可用"];
  return [
    `- 证据日期：${freshness.evidenceDate}`,
    `- 数据来源：${freshness.dataSource}`,
    `- 最近更新：${freshness.lastSyncedAt ?? "不可用"}`,
    `- 状态：${freshness.freshnessStatus} / ${freshness.syncStatus ?? "未知"}`,
    ...(freshness.failureReason ? [`- 失败原因：${freshness.failureReason}`] : []),
    ...(freshness.warning ? [`- 警告：${freshness.warning}`] : [])
  ];
}

function buildEvidenceLines(evidence: ReportEvidence): string[] {
  const lines = [
    `共 ${evidence.summary.totalEvents} 条洞察事件；${evidence.summary.highScoreCount} 条 S/A 级信号；${evidence.summary.p0Count} 条 P0 信号。`,
    `${evidence.summary.reviewDueCount} 项待复核条目、${evidence.summary.reviewedCount} 项已完成复核。`
  ];
  if (evidence.summary.topBrand) {
    lines.push(`品牌压力最高的品牌：${evidence.summary.topBrand}。`);
  }
  for (const event of evidence.sourceEvents.slice(0, 4)) {
    lines.push(`${event.eventLevel} ${event.eventType}：${formatSubject(event)} 得分 ${event.scoreTotal}。${firstEvidence(event)}`);
  }
  return lines;
}

function buildImpact(evidence: ReportEvidence): string {
  if (evidence.summary.p0Count > 0 || evidence.summary.reviewDueCount > 0) {
    return "本报告应推动当天的运营复核、负责人分配以及对高优先级竞品或 SKU 信号的跟进。";
  }
  if (evidence.summary.totalEvents > 0) {
    return "本报告可用于观察趋势方向，但当前证据不需要紧急执行。";
  }
  return "本报告主要记录数据缺口；做决策前请先刷新采集或导入运营数据。";
}

function buildRecommendedActions(evidence: ReportEvidence, confidence: number): AiRecommendedAction[] {
  const actions: AiRecommendedAction[] = [];
  const topEvent = evidence.sourceEvents[0];
  if (topEvent) {
    actions.push({
      action: topEvent.suggestedAction || `在关闭报告前复核 ${formatSubject(topEvent)}`,
      priority: normalizeAiActionPriority(topEvent.eventLevel, confidence),
      reason: topEvent.eventSummary || topEvent.eventTitle,
      risk: "未核对源事件就按报告行动，可能漏掉过期或噪声证据。",
      needs_human_approval: true
    });
  }
  if (evidence.summary.reviewDueCount > 0) {
    actions.push({
      action: `为 ${evidence.summary.reviewDueCount} 项待复核条目分配负责人`,
      priority: normalizeAiActionPriority(evidence.summary.p0Count > 0 ? "P1" : "P2", confidence),
      reason: "待复核条目是信号发现与结果复盘之间的交接环节。",
      risk: "跳过复核归因会削弱后续规则与 SOP 质量。",
      needs_human_approval: true
    });
  }
  if (actions.length > 0) {
    return actions.slice(0, 5);
  }
  return [{
    action: "先刷新数据采集并重新生成报告，再分配执行工作",
    priority: normalizeAiActionPriority("P2", confidence),
    reason: "当前报告范围内没有洞察事件或复核结果。",
    risk: "缺少新鲜证据的报告容易产生低价值任务。",
    needs_human_approval: true
  }];
}

function buildEvidenceSummary(
  events: InsightEvent[],
  reviewDueEvents: InsightEvent[],
  reviewedEvents: InsightEvent[]
): ReportEvidence["summary"] {
  return {
    totalEvents: events.length,
    p0Count: events.filter((event) => event.eventLevel === "P0").length,
    highScoreCount: events.filter((event) => event.scoreLevel === "S" || event.scoreLevel === "A").length,
    reviewDueCount: reviewDueEvents.length,
    reviewedCount: reviewedEvents.length,
    topBrand: topBrand(events)
  };
}

function buildPeriodSummary(report: PeriodInsightReport): ReportEvidence["summary"] {
  return {
    totalEvents: report.summary.totalEvents,
    p0Count: report.topEvents.filter((event) => event.eventLevel === "P0").length,
    highScoreCount: report.summary.sLevelCount + report.summary.aLevelCount,
    reviewDueCount: report.summary.reviewDueCount,
    reviewedCount: report.summary.reviewedCount,
    topBrand: report.topBrands[0]?.brand ?? null
  };
}

function calculateConfidence(evidence: ReportEvidence): number {
  let score = 0.35;
  if (evidence.summary.totalEvents > 0) score += 0.25;
  if (evidence.summary.highScoreCount > 0) score += 0.12;
  if (evidence.summary.reviewDueCount > 0 || evidence.summary.reviewedCount > 0) score += 0.1;
  if (evidence.markdown.trim()) score += 0.08;
  return Math.min(0.85, Number(score.toFixed(2)));
}

function rankEvents(events: InsightEvent[]): InsightEvent[] {
  return [...events].sort((left, right) => right.scoreTotal - left.scoreTotal || left.eventTitle.localeCompare(right.eventTitle));
}

function topBrand(events: InsightEvent[]): string | null {
  const counts = new Map<string, number>();
  for (const event of events) {
    const brand = event.brand?.trim();
    if (brand) counts.set(brand, (counts.get(brand) ?? 0) + 1);
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))[0]?.[0] ?? null;
}


function formatSubject(event: InsightEvent): string {
  return [event.brand, event.asin].filter(Boolean).join(" ") || event.brand || event.asin || "品牌级事件";
}

function firstEvidence(event: InsightEvent): string {
  return event.evidence.evidenceItems[0] ?? event.eventSummary.split("\n")[0] ?? "暂无证据摘要。";
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
