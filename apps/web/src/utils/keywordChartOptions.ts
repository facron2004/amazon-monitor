import type { SerpSnapshot } from "@amazon-monitor/shared";
import { chartPalette, chartNeutral, chartGradient, chartSurface, chartTooltipChrome } from "./chartTheme";

export function buildKeywordChartOption(snapshots: SerpSnapshot[]) {
  const items = snapshots.slice(0, 12);

  return {
    aria: {
      show: true,
      description: "关键词监控图，用于对比当前价格与绝对排名。"
    },
    color: [chartPalette.blue, chartPalette.orange],
    animationDuration: 450,
    tooltip: {
      trigger: "axis",
      axisPointer: {
        type: "shadow",
        shadowStyle: {
          color: chartSurface.pointer
        }
      },
      backgroundColor: chartTooltipChrome.background,
      borderColor: chartNeutral.separator,
      borderWidth: 1,
      textStyle: { color: chartNeutral.label },
      extraCssText: chartTooltipChrome.shadow
    },
    legend: {
      top: 0,
      right: 0,
      icon: "roundRect",
      itemWidth: 14,
      itemHeight: 10,
      textStyle: {
        color: chartNeutral.labelSecondary,
        fontFamily: "Noto Sans SC",
        fontWeight: 600
      }
    },
    grid: { top: 54, left: 48, right: 36, bottom: 56 },
    xAxis: {
      type: "category",
      data: items.map((item) => item.asin),
      axisLabel: {
        rotate: 18,
        color: chartNeutral.labelSecondary,
        fontFamily: "Noto Sans SC",
        margin: 14
      },
      axisTick: { show: false },
      axisLine: { lineStyle: { color: chartNeutral.separator } }
    },
    yAxis: [
      {
        type: "value",
        name: "价格",
        nameTextStyle: {
          color: chartNeutral.labelSecondary,
          fontWeight: 600,
          padding: [0, 0, 6, 0]
        },
        axisLabel: {
          formatter: "${value}",
          color: chartNeutral.labelSecondary,
          fontFamily: "Noto Sans SC"
        },
        splitLine: { lineStyle: { color: chartNeutral.separatorSoft, type: "dashed" } }
      },
      {
        type: "value",
        name: "排名",
        inverse: true,
        nameTextStyle: {
          color: chartNeutral.labelSecondary,
          fontWeight: 600,
          padding: [0, 0, 6, 0]
        },
        axisLabel: {
          color: chartNeutral.labelSecondary,
          fontFamily: "Noto Sans SC"
        },
        splitLine: { show: false }
      }
    ],
    series: [
      {
        name: "当前价格",
        type: "bar",
        data: items.map((item) => item.currentPrice ?? 0),
        barWidth: 16,
        itemStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: chartPalette.blueLighter },
              { offset: 1, color: chartPalette.blue }
            ]
          },
          borderRadius: [4, 4, 0, 0]
        }
      },
      {
        name: "绝对排名",
        type: "line",
        yAxisIndex: 1,
        data: items.map((item) => item.absoluteRank),
        smooth: true,
        symbol: "circle",
        symbolSize: 6,
        lineStyle: { width: 3, color: chartPalette.orange },
        itemStyle: { color: chartPalette.orange, borderColor: chartSurface.white, borderWidth: 2 },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: chartGradient.orange[0] },
              { offset: 1, color: chartGradient.orange[1] }
            ]
          }
        }
      }
    ]
  };
}
