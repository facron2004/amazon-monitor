import type { AdDailyMetric, AdsWorkflowInsight, AdsWorkflowItem, AdsWorkflowLevel } from "@amazon-monitor/shared";

const TARGET_ACOS = 0.3;
const SCALE_ACOS = 0.18;
const MIN_MEANINGFUL_SPEND = 20;
const BUDGET_NEAR_CAP = 0.9;
const SPEND_SPIKE_RATIO = 1.3;

export interface AdsMetricHistoryContext {
  spend7dAvg: number | null;
  sales7dAvg: number | null;
}

export function buildAdsWorkflowItem(
  metric: AdDailyMetric,
  product: { sku: string; asin: string } | null,
  history?: AdsMetricHistoryContext
): AdsWorkflowItem {
  const insights = buildAdsInsights(metric, history);
  const wasteScore = scoreWaste(metric, insights);
  const scaleScore = scoreScale(metric, insights);
  const efficiencyScore = Math.max(0, Math.min(100, 100 - wasteScore + Math.round(scaleScore / 3)));
  return {
    metric,
    productSku: product?.sku ?? null,
    productAsin: product?.asin ?? null,
    level: deriveLevel(insights),
    efficiencyScore,
    wasteScore,
    scaleScore,
    insights
  };
}

function buildAdsInsights(metric: AdDailyMetric, history?: AdsMetricHistoryContext): AdsWorkflowInsight[] {
  const insights: AdsWorkflowInsight[] = [];
  const spend = metric.spend ?? 0;
  const sales = metric.sales ?? 0;
  const acos = metric.acos ?? (sales > 0 ? spend / sales : null);
  const cvr = metric.cvr ?? inferRate(metric.orders, metric.clicks);

  if (spend > 0 && sales <= 0 && spend >= MIN_MEANINGFUL_SPEND) {
    insights.push({
      type: "wasted_spend",
      priority: "P0",
      label: "有花费无销售",
      message: `花费为 ${spend.toFixed(2)}，但没有归因销售。`,
      suggestion: "检查搜索词、添加否定词，在转化证据改善前降低出价或预算。",
      evidence: [`spend=${spend.toFixed(2)}`, "sales=0"]
    });
  }

  if (acos !== null && acos >= TARGET_ACOS * 1.3) {
    insights.push({
      type: "acos_high",
      priority: acos >= TARGET_ACOS * 1.8 ? "P0" : "P1",
      label: "ACOS 高于目标",
      message: `ACOS ${(acos * 100).toFixed(1)}%，超出 30% 目标缓冲。`,
      suggestion: "降低出价、复核搜索词质量，把预算转向转化更高的广告活动。",
      evidence: [`acos=${(acos * 100).toFixed(1)}%`, "target=30%"]
    });
  }

  if (isSpendSpike(spend, sales, history)) {
    insights.push({
      type: "spend_spike",
      priority: "P1",
      label: "花费激增但销售未提升",
      message: "花费较 7 天均值上涨至少 30%，而销售未见改善。",
      suggestion: "检查搜索词、添加否定词、降低弱势出价，或将预算转向更稳定的目标。",
      evidence: [
        `spend=${spend.toFixed(2)}`,
        `avg_7d_spend=${history?.spend7dAvg?.toFixed(2) ?? "n/a"}`,
        `avg_7d_sales=${history?.sales7dAvg?.toFixed(2) ?? "n/a"}`
      ]
    });
  }

  if (metric.budgetUsageRate !== null && metric.budgetUsageRate !== undefined && metric.budgetUsageRate >= BUDGET_NEAR_CAP && acos !== null && acos <= SCALE_ACOS && (cvr ?? 0) >= 0.08) {
    insights.push({
      type: "scale_opportunity",
      priority: "P1",
      label: "预算受限的放量机会",
      message: `预算使用率 ${(metric.budgetUsageRate * 100).toFixed(1)}%，ACOS ${(acos * 100).toFixed(1)}%。`,
      suggestion: "在确认库存与利润率安全后，考虑提高预算或出价。",
      evidence: [`budget_usage=${(metric.budgetUsageRate * 100).toFixed(1)}%`, `cvr=${((cvr ?? 0) * 100).toFixed(1)}%`]
    });
  }

  if (insights.length === 0 && metric.clicks === null && metric.spend === null) {
    insights.push({
      type: "data_gap",
      priority: "P2",
      label: "缺少广告数据",
      message: "该行缺少点击与花费数据。",
      suggestion: "在做预算决策前，先导入 Amazon Ads 每日报表。",
      evidence: ["缺少点击数据", "缺少花费数据"]
    });
  }

  return insights;
}

function isSpendSpike(spend: number, sales: number, history: AdsMetricHistoryContext | undefined): boolean {
  if (!history || history.spend7dAvg === null || history.spend7dAvg < MIN_MEANINGFUL_SPEND) return false;
  const spendSpiked = spend >= history.spend7dAvg * SPEND_SPIKE_RATIO;
  const salesNotImproving = history.sales7dAvg === null || sales <= history.sales7dAvg;
  return spendSpiked && salesNotImproving;
}

function deriveLevel(insights: AdsWorkflowInsight[]): AdsWorkflowLevel {
  if (insights.some((insight) => insight.priority === "P0")) return "risk";
  if (insights.some((insight) => insight.type === "scale_opportunity")) return "scale";
  if (insights.length > 0) return "watch";
  return "healthy";
}

function scoreWaste(metric: AdDailyMetric, insights: AdsWorkflowInsight[]): number {
  let score = insights.some((insight) => insight.type === "wasted_spend") ? 70 : 0;
  const acos = metric.acos ?? ((metric.spend ?? 0) > 0 && (metric.sales ?? 0) > 0 ? (metric.spend ?? 0) / (metric.sales ?? 1) : null);
  if (acos !== null && acos > TARGET_ACOS) {
    score += Math.min(30, Math.round((acos - TARGET_ACOS) * 100));
  }
  return Math.min(100, score);
}

function scoreScale(metric: AdDailyMetric, insights: AdsWorkflowInsight[]): number {
  if (!insights.some((insight) => insight.type === "scale_opportunity")) return 0;
  const usage = metric.budgetUsageRate ?? 0;
  return Math.min(100, 60 + Math.round(usage * 40));
}

function inferRate(numerator: number | null, denominator: number | null): number | null {
  if (numerator === null || denominator === null || denominator <= 0) return null;
  return numerator / denominator;
}
