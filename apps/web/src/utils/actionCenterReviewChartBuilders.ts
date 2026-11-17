import type { InsightEvent } from "@amazon-monitor/shared";
import {
  getReviewCadenceChartData,
  getReviewOutcomeMixData,
} from "./actionCenterChartData";
import {
  actionChartTooltip as tooltip,
  chartTextStyle,
  type ActionCenterSeries,
} from "./actionCenterChartTheme";
import { chartPalette, chartNeutral } from "./chartTheme";

export function buildReviewCadenceChartOption(
  visibleEvents: InsightEvent[],
  reviewDueEvents: InsightEvent[],
  currentDate: string,
) {
  const data = getReviewCadenceChartData(
    visibleEvents,
    reviewDueEvents,
    currentDate,
  );

  return {
    aria: {
      show: true,
      description: "Action Center 复盘节奏图，按到期窗口和优先级拆分。",
    },
    animationDuration: 420,
    color: [chartPalette.red, chartPalette.orange, chartNeutral.labelSecondary],
    tooltip: { ...tooltip, trigger: "axis", axisPointer: { type: "shadow" } },
    legend: {
      bottom: 0,
      icon: "roundRect",
      textStyle: chartTextStyle,
    },
    grid: { top: 20, right: 16, bottom: 44, left: 40 },
    xAxis: {
      type: "category",
      data: data.map((item) => item.name),
      axisTick: { show: false },
      axisLine: { lineStyle: { color: chartNeutral.separator } },
      axisLabel: chartTextStyle,
    },
    yAxis: {
      type: "value",
      minInterval: 1,
      splitLine: { lineStyle: { color: chartNeutral.separatorSoft, type: "dashed" } },
      axisLabel: chartTextStyle,
    },
    series: [
      {
        name: "P0",
        type: "bar",
        stack: "priority",
        data: data.map((item) => item.P0),
        barWidth: 28,
        itemStyle: { borderRadius: [7, 7, 0, 0] },
      },
      {
        name: "P1",
        type: "bar",
        stack: "priority",
        data: data.map((item) => item.P1),
        barWidth: 28,
      },
      {
        name: "P2",
        type: "bar",
        stack: "priority",
        data: data.map((item) => item.P2),
        barWidth: 28,
      },
    ] satisfies ActionCenterSeries[],
  };
}

export function buildReviewOutcomeMixChartOption(events: InsightEvent[]) {
  const data = getReviewOutcomeMixData(events);
  const reviewedCount = events.filter(
    (event) => event.reviewResult !== null,
  ).length;

  return {
    aria: {
      show: true,
      description: `Action Center 复盘结果分布图，当前 ${reviewedCount} 个已复盘事件。`,
    },
    animationDuration: 420,
    color: [chartPalette.green, chartPalette.greenDeep, chartPalette.orange, chartPalette.red, chartNeutral.labelSecondary],
    tooltip: { ...tooltip, trigger: "item" },
    legend: {
      bottom: 0,
      icon: "roundRect",
      textStyle: chartTextStyle,
    },
    title: {
      text: String(reviewedCount),
      subtext: "已复盘",
      left: "center",
      top: "35%",
      textStyle: { color: chartNeutral.label, fontSize: 24, fontWeight: 800 },
      subtextStyle: { color: chartNeutral.labelSecondary, fontSize: 12 },
    },
    series: [
      {
        name: "复盘结果",
        type: "pie",
        radius: ["52%", "72%"],
        center: ["50%", "43%"],
        avoidLabelOverlap: true,
        label: { show: false },
        emphasis: { label: { show: true, fontSize: 12, fontWeight: 700 } },
        data,
      },
    ] satisfies ActionCenterSeries[],
  };
}
