import type { AgentTaskType } from "@amazon-monitor/shared";
import { classifyAgentTask } from "./orchestrator.js";

// Authored regression labels, not real-user traffic or blind human annotation.
const groups: Array<{ label: AgentTaskType; prompts: string[] }> = [
  { label: "query", prompts: ["What is the current rank?", "查看当前价格", "B0SYNTH001 现在多少评分", "查询关键词位置", "Show the last snapshot", "Read the latest category", "今天是否有数据", "List the stored ASINs", "Get yesterday's price", "当前 Coupon 是多少"] },
  { label: "investigation", prompts: ["差评主题归因", "调查 B0SYNTH001", "分析上周报告中的差评原因", "Investigate last report discrepancies", "Review sentiment themes for B0SYNTH001", "找出近期异常", "为什么 BSR 下降", "哪些新品进入 Top50", "VOC 痛点研究", "Analyze the price changes"] },
  { label: "patrol", prompts: ["执行每日巡检", "每日检查类目", "Run daily check", "Patrol monitored ASINs", "巡检价格异常", "今天的巡检", "Daily check reviews", "类目巡检任务", "Patrol the keyword rankings", "执行每日检查并列出风险"] },
  { label: "report", prompts: ["导出分析报告", "生成周报报告", "汇总本周情况", "Create a report", "Export monthly report", "Weekly summary", "报告近七天价格", "Summarize in a summary", "发送运营报告", "汇总差评主题"] },
  { label: "action", prompts: ["创建跟进任务", "发送通知", "监控 B0SYNTH001", "Create a follow-up task", "Send the notification", "Export stored data", "Monitor B0SYNTH002", "导出原始快照", "创建差评复核任务", "添加监控商品"] },
];
export const agentRoutingCases = groups.flatMap(({ label, prompts }) => prompts.map((prompt, index) => ({ id: `${label}-${index + 1}`, prompt, expected: label })));

export function evaluateAgentRouting() {
  const labels: AgentTaskType[] = ["query", "investigation", "patrol", "report", "action"];
  const matrix = Object.fromEntries(labels.map((label) => [label, Object.fromEntries(labels.map((prediction) => [prediction, 0]))]));
  const results = agentRoutingCases.map((sample) => {
    const actual = classifyAgentTask(sample.prompt);
    matrix[sample.expected]![actual] = (matrix[sample.expected]![actual] ?? 0) + 1;
    return { ...sample, actual, correct: actual === sample.expected };
  });
  return { dataset: "synthetic-routing-regression-v1", synthetic: true, count: results.length,
    accuracy: results.filter((row) => row.correct).length / results.length,
    matrix, failures: results.filter((row) => !row.correct), results };
}
