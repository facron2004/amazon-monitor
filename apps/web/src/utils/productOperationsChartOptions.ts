import type { OwnedProductDailyMetric } from "@amazon-monitor/shared";
import { chartPalette, chartNeutral, chartSurface } from "./chartTheme";

export type ProductTrendMode = "commercial" | "ads" | "visibility";

const textStyle = {
  color: chartNeutral.labelSecondary,
  fontFamily: "Inter, Noto Sans SC, Microsoft YaHei, sans-serif",
  fontSize: 11,
};

const axisLine = { lineStyle: { color: chartNeutral.separator } };
const splitLine = { lineStyle: { color: chartNeutral.separatorSoft, type: "dashed" } };

export function buildProductOperationsChartOption(
  metrics: OwnedProductDailyMetric[],
  mode: ProductTrendMode,
) {
  const rows = [...metrics].sort((a, b) => a.date.localeCompare(b.date));
  const base = {
    aria: {
      show: true,
      description: `SKU ${mode} trend from ${rows[0]?.date ?? "unknown"} to ${rows.at(-1)?.date ?? "unknown"}.`,
    },
    animationDuration: 280,
    tooltip: {
      trigger: "axis",
      backgroundColor: chartSurface.translucentStrong,
      borderColor: chartNeutral.separator,
      textStyle: { color: chartNeutral.label },
    },
    legend: {
      top: 0,
      right: 0,
      icon: "roundRect",
      textStyle,
    },
    grid: { top: 42, right: 42, bottom: 30, left: 46 },
    xAxis: {
      type: "category",
      data: rows.map((row) => row.date.slice(5)),
      axisTick: { show: false },
      axisLine,
      axisLabel: textStyle,
    },
  };

  if (mode === "commercial") {
    return {
      ...base,
      color: [chartPalette.blue, chartPalette.greenDeep],
      yAxis: valueAndPercentAxes("销售额", "毛利率"),
      series: [
        barSeries("销售额", rows.map((row) => row.salesAmount)),
        lineSeries("毛利率", rows.map((row) => percent(row.grossMargin)), 1),
      ],
    };
  }
  if (mode === "ads") {
    return {
      ...base,
      color: [chartPalette.purple, chartPalette.orange],
      yAxis: valueAndPercentAxes("广告花费", "ACOS"),
      series: [
        barSeries("广告花费", rows.map((row) => row.adSpend)),
        lineSeries("ACOS", rows.map((row) => percent(row.acos)), 1),
      ],
    };
  }
  return {
    ...base,
    color: [chartPalette.greenDeep, chartPalette.blue, chartPalette.red],
    yAxis: [
      {
        type: "value",
        name: "库存天数",
        axisLine,
        splitLine,
        axisLabel: textStyle,
      },
      {
        type: "value",
        name: "排名",
        inverse: true,
        axisLine,
        splitLine: { show: false },
        axisLabel: textStyle,
      },
    ],
    series: [
      lineSeries("库存天数", rows.map((row) => row.inventoryDays)),
      lineSeries("核心词排名", rows.map((row) => row.keywordRank), 1),
      lineSeries("BSR", rows.map((row) => row.bsrRank), 1),
    ],
  };
}

export function hasProductTrendEvidence(
  metrics: OwnedProductDailyMetric[],
  mode: ProductTrendMode,
): boolean {
  const fields: Array<keyof OwnedProductDailyMetric> = mode === "commercial"
    ? ["salesAmount", "grossMargin"]
    : mode === "ads"
      ? ["adSpend", "acos"]
      : ["inventoryDays", "keywordRank", "bsrRank"];
  return metrics.some((metric) => fields.some((field) => metric[field] !== null));
}

function valueAndPercentAxes(valueName: string, percentName: string) {
  return [
    {
      type: "value",
      name: valueName,
      axisLine,
      splitLine,
      axisLabel: textStyle,
    },
    {
      type: "value",
      name: percentName,
      axisLine,
      splitLine: { show: false },
      axisLabel: { ...textStyle, formatter: "{value}%" },
    },
  ];
}

function barSeries(name: string, data: Array<number | null>) {
  return {
    name,
    type: "bar",
    data,
    barMaxWidth: 18,
    itemStyle: { borderRadius: [3, 3, 0, 0] },
  };
}

function lineSeries(
  name: string,
  data: Array<number | null>,
  yAxisIndex = 0,
) {
  return {
    name,
    type: "line",
    data,
    yAxisIndex,
    connectNulls: false,
    showSymbol: data.length <= 14,
    symbolSize: 5,
    lineStyle: { width: 2 },
  };
}

function percent(value: number | null): number | null {
  return value === null ? null : Number((value * 100).toFixed(2));
}
