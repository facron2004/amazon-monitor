import type {
  AdsWorkflowInsight,
  AdsWorkflowItem,
  AiAdsAnalysisResponse,
  AiAdsOptimizationArtifact,
  AiAgentOutput,
  AiRecommendedAction
} from "@amazon-monitor/shared";
import type { Store } from "../store.js";
import { assessDataFreshness, guardAgentOutput } from "./ai-data-freshness.js";
import { normalizeAiActionPriority, validateAiAgentOutput } from "./ai-agent-policy.js";

const ADS_ANALYST_MODEL = "deterministic-ads-analyst-v3";

interface AdsAnalysisInput {
  date: string;
  orgId: number;
}

export function analyzeAds(store: Store, input: AdsAnalysisInput): AiAdsAnalysisResponse {
  const summary = store.getAdsWorkflowSummary({
    orgId: input.orgId,
    date: input.date,
    limit: 200
  });
  const dataFreshness = assessDataFreshness({
    evidenceDate: input.date,
    records: summary.items.map((item) => item.metric),
    maxAgeHours: 24,
    dataLabel: "Ads"
  });
  const baseOutput = buildAdsAnalystOutput(
    summary.items,
    input.date,
    summary.items.length === 0 ? 0.35 : 0.72
  );
  const output = guardAgentOutput(baseOutput, dataFreshness, {
    action: "在调整出价、预算或否定词前，先导入完整的 Ads 每日数据",
    priority: "P2",
    reason: dataFreshness.warning ?? "Ads 证据尚未就绪。",
    risk: "过期或不完整的归因数据可能误砍盈利流量，或放大亏损投放。",
    needs_human_approval: true
  });
  const validationErrors = validateAiAgentOutput(output);
  const inputContextJson = JSON.stringify({
    date: input.date,
    orgId: input.orgId,
    itemCount: summary.items.length,
    riskCount: summary.riskCount,
    scaleCount: summary.scaleCount,
    dataFreshness,
    generatedAt: new Date().toISOString()
  });

  if (validationErrors.length > 0) {
    store.createAiRun({
      orgId: input.orgId,
      agentType: "ads_analyst",
      inputContextJson,
      output: null,
      model: ADS_ANALYST_MODEL,
      status: "failed",
      errorMessage: validationErrors.join("; ")
    });
    throw Object.assign(new Error(`Invalid AI Agent output: ${validationErrors.join("; ")}`), { statusCode: 500 });
  }

  const run = store.createAiRun({
    orgId: input.orgId,
    agentType: "ads_analyst",
    inputContextJson,
    output,
    model: ADS_ANALYST_MODEL,
    status: "success",
    tokenUsage: null,
    errorMessage: null
  });
  return { date: input.date, output, run, summary };
}

function buildAdsAnalystOutput(items: AdsWorkflowItem[], date: string, confidence: number): AiAgentOutput {
  const prioritizedItems = prioritizeItems(items);
  const evidence = prioritizedItems.length > 0
    ? prioritizedItems.slice(0, 5).map(itemEvidence)
    : [`${date}: 暂无可分析的 Ads 每日指标。`];
  const recommendedActions = prioritizedItems.flatMap((item) => actionsFromItem(item, confidence)).slice(0, 5);

  return {
    summary: buildSummary(items, date),
    evidence,
    impact: buildImpact(items),
    recommended_actions: recommendedActions.length > 0
      ? recommendedActions
      : [fallbackAction(confidence)],
    confidence,
    artifacts: {
      adsOptimization: buildAdsOptimizationArtifact(items, date)
    }
  };
}

function buildAdsOptimizationArtifact(items: AdsWorkflowItem[], date: string): AiAdsOptimizationArtifact {
  const riskItems = items.filter((item) => item.level === "risk" || item.level === "watch");
  const scaleItems = items.filter((item) => item.level === "scale");
  return {
    evidenceDate: date,
    wasteCandidates: riskItems
      .filter((item) => hasInsight(item, "wasted_spend") || hasInsight(item, "acos_high") || hasInsight(item, "spend_spike"))
      .map((item) => ({
        campaign: item.metric.campaignName,
        target: targetLabel(item),
        spend: item.metric.spend,
        sales: item.metric.sales,
        clicks: item.metric.clicks,
        reason: wasteReason(item),
        evidence: item.insights.flatMap((insight) => insight.evidence).filter(Boolean)
      })),
    negativeKeywordSuggestions: buildNegativeSuggestions(riskItems),
    bidAdjustments: [
      ...riskItems
        .filter((item) => hasInsight(item, "wasted_spend") || hasInsight(item, "acos_high") || hasInsight(item, "spend_spike"))
        .map((item) => ({
          target: targetLabel(item),
          campaign: item.metric.campaignName,
          direction: "decrease" as const,
          suggestedChangePercent: hasInsight(item, "wasted_spend") ? 20 : 15,
          reason: wasteReason(item),
          evidence: metricEvidence(item)
        })),
      ...scaleItems.map((item) => ({
        target: targetLabel(item),
        campaign: item.metric.campaignName,
        direction: "increase" as const,
        suggestedChangePercent: 10,
        reason: "ACOS 较低、转化证据可用且预算利用率高，适合进行可控的放量测试。",
        evidence: metricEvidence(item)
      }))
    ],
    budgetAdjustments: [
      ...riskItems
        .filter((item) => hasInsight(item, "wasted_spend") || hasInsight(item, "spend_spike"))
        .map((item) => ({
          campaign: item.metric.campaignName,
          direction: "decrease" as const,
          currentBudget: item.metric.budget,
          suggestedChangePercent: 10,
          reason: "在复核搜索词质量与转化证据期间，先降低曝光。",
          guardrails: [
            "确认该广告活动没有在保护战略性自然关键词。",
            "应用调整前先复核广告位与搜索词数据。"
          ]
        })),
      ...scaleItems.map((item) => ({
        campaign: item.metric.campaignName,
        direction: "increase" as const,
        currentBudget: item.metric.budget,
        suggestedChangePercent: 10,
        reason: "该广告活动效率高且接近预算上限，适合执行一次有边界的预算测试。",
        guardrails: [
          "放量前先确认库存覆盖与利润率。",
          "在下一个完整归因窗口结束后复查 ACOS 与 CVR。"
        ]
      }))
    ],
    scaleCandidates: scaleItems.map((item) => ({
      campaign: item.metric.campaignName,
      target: targetLabel(item),
      acos: item.metric.acos,
      cvr: item.metric.cvr,
      budgetUsageRate: item.metric.budgetUsageRate,
      recommendation: "在库存与利润率审批通过后，测试 10% 的出价或预算提升。",
      evidence: metricEvidence(item)
    })),
    dataGaps: buildAdsDataGaps(items),
    riskNotes: [
      "所有出价、预算和否定词调整都需要人工审批，不得自动提交。",
      "Ads 指标模型中没有当前出价数据，因此建议采用有边界的百分比调整，而不是虚构出价值。",
      "添加否定词或调整广告活动预算前，应先复核搜索词与广告位报表。"
    ]
  };
}

function buildNegativeSuggestions(items: AdsWorkflowItem[]): AiAdsOptimizationArtifact["negativeKeywordSuggestions"] {
  return items.flatMap((item) => {
    const term = item.metric.searchTerm ?? item.metric.targetText;
    if (!term || (!hasInsight(item, "wasted_spend") && !hasInsight(item, "spend_spike"))) return [];
    const noSales = (item.metric.sales ?? 0) <= 0 && (item.metric.spend ?? 0) > 0;
    return [{
      term,
      matchType: item.metric.searchTerm && noSales ? "exact" as const : "review_only" as const,
      campaign: item.metric.campaignName,
      reason: noSales
        ? "该搜索词有可观花费，但没有归因销售额。"
        : "花费上升但销售额未同步改善；否定前请先检查查询相关性。",
      evidence: metricEvidence(item)
    }];
  });
}

function buildAdsDataGaps(items: AdsWorkflowItem[]): string[] {
  const gaps = ["当前出价值与广告位层级表现数据不可用。"];
  if (items.length === 0) {
    gaps.push("所选日期没有可用的 Ads 每日指标。");
    return gaps;
  }
  if (items.some((item) => !item.metric.searchTerm)) {
    gaps.push("部分行缺少搜索词证据；仅靠目标层级数据不足以自动添加否定词。");
  }
  if (items.some((item) => item.metric.budget === null)) {
    gaps.push("部分广告活动缺少当前每日预算。");
  }
  return gaps;
}

function hasInsight(item: AdsWorkflowItem, type: AdsWorkflowInsight["type"]): boolean {
  return item.insights.some((insight) => insight.type === type);
}

function targetLabel(item: AdsWorkflowItem): string {
  return item.metric.searchTerm ?? item.metric.targetText ?? item.metric.adGroupName ?? item.metric.campaignName;
}

function wasteReason(item: AdsWorkflowItem): string {
  return item.insights
    .filter((insight) => insight.type === "wasted_spend" || insight.type === "acos_high" || insight.type === "spend_spike")
    .map((insight) => insight.message)
    .join(" ");
}

function metricEvidence(item: AdsWorkflowItem): string[] {
  const metric = item.metric;
  return [
    `spend=${metric.spend?.toFixed(2) ?? "n/a"}`,
    `sales=${metric.sales?.toFixed(2) ?? "n/a"}`,
    `clicks=${metric.clicks ?? "n/a"}`,
    `acos=${metric.acos === null ? "n/a" : `${(metric.acos * 100).toFixed(1)}%`}`,
    `cvr=${metric.cvr === null ? "n/a" : `${(metric.cvr * 100).toFixed(1)}%`}`,
    `budget_usage=${metric.budgetUsageRate === null ? "n/a" : `${(metric.budgetUsageRate * 100).toFixed(1)}%`}`
  ];
}

function prioritizeItems(items: AdsWorkflowItem[]): AdsWorkflowItem[] {
  return [...items].sort((left, right) => {
    if (left.level === "risk" && right.level !== "risk") return -1;
    if (right.level === "risk" && left.level !== "risk") return 1;
    if (left.level === "scale" && right.level !== "scale") return -1;
    if (right.level === "scale" && left.level !== "scale") return 1;
    return Math.max(right.wasteScore, right.scaleScore) - Math.max(left.wasteScore, left.scaleScore);
  });
}

function buildSummary(items: AdsWorkflowItem[], date: string): string {
  if (items.length === 0) {
    return `${date}: 未找到 Ads 指标，暂时无法诊断花费浪费与放量机会。`;
  }
  const riskCount = items.filter((item) => item.level === "risk").length;
  const scaleCount = items.filter((item) => item.level === "scale").length;
  return `${date}: 已复核 ${items.length} 个 Ads 目标，其中 ${riskCount} 个风险项、${scaleCount} 个放量机会。`;
}

function buildImpact(items: AdsWorkflowItem[]): string {
  if (items.some((item) => item.level === "risk")) {
    return "未经处理的 Ads 浪费会挤占盈利广告活动的预算，或掩盖需要搜索词复核的转化问题。";
  }
  if (items.some((item) => item.level === "scale")) {
    return "盈利广告活动可能受预算限制；经运营复核后存在可控的订单增长机会。";
  }
  return "当前 Ads 证据不紧急；调整出价、预算或否定词前继续观察。";
}

function actionsFromItem(item: AdsWorkflowItem, confidence: number): AiRecommendedAction[] {
  return item.insights.slice(0, 2).map((insight) => actionFromInsight(item, insight, confidence));
}

function actionFromInsight(
  item: AdsWorkflowItem,
  insight: AdsWorkflowInsight,
  confidence: number
): AiRecommendedAction {
  return {
    action: `${insight.suggestion} (${itemLabel(item)})`,
    priority: normalizeAiActionPriority(insight.priority, confidence),
    reason: insight.message,
    risk: insight.type === "scale_opportunity"
      ? "如果转化或库存约束发生变化，过快放量可能推高 ACOS。"
      : "证据误读时调整出价、预算或否定词，可能造成流量下滑。",
    needs_human_approval: true
  };
}

function fallbackAction(confidence: number): AiRecommendedAction {
  return {
    action: "在调整出价、预算或否定词前，先导入 Ads 每日指标",
    priority: normalizeAiActionPriority("P2", confidence),
    reason: "Ads 分析师尚缺乏足够的花费、销售额、点击或转化证据。",
    risk: "缺少新鲜 Ads 数据时行动，可能误砍盈利流量或放大亏损投放。",
    needs_human_approval: true
  };
}

function itemEvidence(item: AdsWorkflowItem): string {
  const metric = item.metric;
  const acos = metric.acos == null ? "n/a" : `${Math.round(metric.acos * 100)}%`;
  const spend = metric.spend == null ? "n/a" : metric.spend.toFixed(2);
  const sales = metric.sales == null ? "n/a" : metric.sales.toFixed(2);
  return `${itemLabel(item)}：${item.level}，花费 ${spend}，销售额 ${sales}，ACOS ${acos}。`;
}

function itemLabel(item: AdsWorkflowItem): string {
  const metric = item.metric;
  return item.productSku ?? item.productAsin ?? metric.targetText ?? metric.searchTerm ?? metric.campaignName;
}
