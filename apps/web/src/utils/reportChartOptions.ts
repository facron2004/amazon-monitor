import type { PeriodInsightReportResponse } from "../api-types";
import { chartPalette, chartNeutral, chartTooltipChrome } from "./chartTheme";

type EchartsSeriesData = Array<string | number | { name: string; value: number }>;

interface ReportSeries {
  name: string;
  type: "bar" | "line" | "pie";
  data: EchartsSeriesData;
  [key: string]: unknown;
}

const chartTextStyle = {
  color: chartNeutral.labelSecondary,
  fontFamily: "Noto Sans SC, Microsoft YaHei, sans-serif"
};

const tooltip = {
  backgroundColor: chartTooltipChrome.background,
  borderColor: chartNeutral.separator,
  borderWidth: 1,
  textStyle: { color: chartNeutral.label },
  extraCssText: chartTooltipChrome.shadow
};

export function buildSignalMixChartOption(report: PeriodInsightReportResponse) {
  const summary = report.summary;
  const categories = ["S级", "A级", "核心风险", "新品突破"];
  const values = [summary.sLevelCount, summary.aLevelCount, summary.coreRiskCount, summary.newBreakoutCount];

  return {
    aria: {
      show: true,
      description: `${report.period} signal mix chart for ${report.startDate} to ${report.endDate}.`
    },
    color: [chartPalette.red],
    animationDuration: 420,
    tooltip: { ...tooltip, trigger: "axis", axisPointer: { type: "shadow" } },
    grid: { top: 28, right: 16, bottom: 34, left: 44 },
    xAxis: {
      type: "category",
      data: categories,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: chartNeutral.separator } },
      axisLabel: chartTextStyle
    },
    yAxis: {
      type: "value",
      splitLine: { lineStyle: { color: chartNeutral.separatorSoft, type: "dashed" } },
      axisLabel: chartTextStyle
    },
    series: [
      {
        name: "信号",
        type: "bar",
        data: values,
        barWidth: 24,
        itemStyle: {
          borderRadius: [6, 6, 0, 0],
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: chartPalette.redLight },
              { offset: 1, color: chartPalette.red }
            ]
          }
        }
      }
    ] satisfies ReportSeries[]
  };
}

export function buildReviewLoopChartOption(report: PeriodInsightReportResponse) {
  const summary = report.summary;
  const due = summary.reviewDueCount;
  const reviewed = summary.reviewedCount;
  const overdue = summary.overdueReviewDueCount;

  return {
    aria: {
      show: true,
      description: `${report.period} review loop chart with ${due} due, ${reviewed} reviewed, and ${overdue} overdue.`
    },
    color: [chartPalette.blue, chartPalette.teal],
    animationDuration: 420,
    tooltip: { ...tooltip, trigger: "item" },
    legend: {
      bottom: 0,
      icon: "roundRect",
      textStyle: chartTextStyle
    },
    title: {
      text: String(due),
      subtext: `待复盘 / ${overdue} 逾期`,
      left: "center",
      top: "36%",
      textStyle: { color: chartNeutral.label, fontSize: 26, fontWeight: 800 },
      subtextStyle: { color: chartNeutral.labelSecondary, fontSize: 12 }
    },
    series: [
      {
        name: "Review loop",
        type: "pie",
        radius: ["54%", "74%"],
        center: ["50%", "44%"],
        avoidLabelOverlap: true,
        label: { show: false },
        emphasis: { label: { show: true, fontSize: 12, fontWeight: 700 } },
        data: [
          { name: "待复盘队列", value: due },
          { name: "已复盘", value: reviewed }
        ]
      }
    ] satisfies ReportSeries[]
  };
}

export function buildBrandPressureChartOption(report: PeriodInsightReportResponse) {
  const brands = report.topBrands.slice(0, 8).reverse();
  const brandNames = brands.map((item) => item.brand);

  return {
    aria: {
      show: true,
      description: `${report.period} brand pressure chart for top brands by event count.`
    },
    color: [chartPalette.blueLight, chartPalette.orange],
    animationDuration: 420,
    tooltip: { ...tooltip, trigger: "axis", axisPointer: { type: "shadow" } },
    legend: {
      top: 0,
      right: 0,
      icon: "roundRect",
      textStyle: chartTextStyle
    },
    grid: { top: 42, right: 24, bottom: 20, left: 92 },
    xAxis: {
      type: "value",
      splitLine: { lineStyle: { color: chartNeutral.separatorSoft, type: "dashed" } },
      axisLabel: chartTextStyle
    },
    yAxis: {
      type: "category",
      data: brandNames,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: chartNeutral.separator } },
      axisLabel: {
        ...chartTextStyle,
        overflow: "truncate",
        width: 78
      }
    },
    series: [
      {
        name: "事件",
        type: "bar",
        stack: "brand",
        data: brands.map((item) => item.eventCount),
        barWidth: 14,
        itemStyle: { borderRadius: [0, 6, 6, 0] }
      },
      {
        name: "核心风险",
        type: "bar",
        stack: "brand",
        data: brands.map((item) => item.coreRiskCount),
        barWidth: 14,
        itemStyle: { borderRadius: [0, 6, 6, 0] }
      }
    ] satisfies ReportSeries[]
  };
}
