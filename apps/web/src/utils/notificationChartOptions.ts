import type {
  NotificationErrorType,
  NotificationTrendPoint
} from "../composables/useNotificationStats.js";
import { chartPalette, chartNeutral, chartGradient, chartSurface, chartTooltipChrome } from "./chartTheme";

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

const axisLine = { lineStyle: { color: chartNeutral.separator } };
const splitLine = { lineStyle: { color: chartNeutral.separatorSoft, type: "dashed" as const } };

export function buildNotificationTrendOption(trend: NotificationTrendPoint[]) {
  return {
    aria: { show: true, description: "近 7 天邮件发送趋势，含成功与失败两条曲线。" },
    animationDuration: 420,
    color: [chartPalette.green, chartPalette.red],
    tooltip: { ...tooltip, trigger: "axis" as const, axisPointer: { type: "shadow" } },
    legend: {
      data: ["成功", "失败"],
      top: 4,
      right: 8,
      icon: "roundRect",
      itemWidth: 12,
      itemHeight: 8,
      textStyle: chartTextStyle
    },
    grid: { top: 36, right: 16, bottom: 30, left: 38 },
    xAxis: {
      type: "category" as const,
      data: trend.map((p) => p.date),
      axisTick: { show: false },
      axisLine,
      axisLabel: chartTextStyle
    },
    yAxis: {
      type: "value" as const,
      minInterval: 1,
      splitLine,
      axisLabel: chartTextStyle
    },
    series: [
      {
        name: "成功",
        type: "line" as const,
        data: trend.map((p) => p.success),
        smooth: true,
        symbol: "circle",
        symbolSize: 6,
        lineStyle: { width: 2.4 },
        areaStyle: {
          color: {
            type: "linear" as const,
            x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [
              { offset: 0, color: chartGradient.green[0] },
              { offset: 1, color: chartGradient.green[1] }
            ]
          }
        }
      },
      {
        name: "失败",
        type: "line" as const,
        data: trend.map((p) => p.failed),
        smooth: true,
        symbol: "circle",
        symbolSize: 6,
        lineStyle: { width: 2.4, type: "dashed" as const }
      }
    ]
  };
}

export function buildNotificationChannelOption(channelMix: { email: number; feishu: number }) {
  const total = channelMix.email + channelMix.feishu;
  return {
    aria: { show: true, description: `通道占比：邮箱 ${channelMix.email}，飞书 ${channelMix.feishu}。` },
    animationDuration: 420,
    color: [chartPalette.blueLight, chartPalette.teal],
    tooltip: {
      ...tooltip,
      trigger: "item" as const,
      formatter: (p: { name: string; value: number; percent: number }) =>
        `${p.name} · ${p.value} 封 (${p.percent}%)`
    },
    legend: {
      bottom: 0,
      icon: "circle",
      itemWidth: 8,
      itemHeight: 8,
      textStyle: chartTextStyle
    },
    series: [
      {
        type: "pie" as const,
        radius: ["48%", "72%"],
        center: ["50%", "44%"],
        avoidLabelOverlap: true,
        itemStyle: { borderColor: chartSurface.white, borderWidth: 2 },
        label: {
          show: true,
          position: "center" as const,
          formatter: () => `{a|${total}}\n{b|累计}`,
          rich: {
            a: { fontSize: 22, fontWeight: 700, color: chartNeutral.label, lineHeight: 26 },
            b: { fontSize: 11, color: chartNeutral.labelTertiary }
          }
        },
        labelLine: { show: false },
        data: [
          { name: "邮箱", value: channelMix.email },
          { name: "飞书", value: channelMix.feishu }
        ]
      }
    ]
  };
}

export function buildNotificationErrorTypeOption(errorTypes: NotificationErrorType[]) {
  const hasData = errorTypes.length > 0;
  const palette = [chartPalette.red, chartPalette.orange, chartPalette.orange, chartPalette.purpleLight, chartPalette.cyan, chartNeutral.labelSecondary];
  return {
    aria: { show: true, description: "失败邮件按错误类型分布。" },
    animationDuration: 420,
    color: palette,
    tooltip: { ...tooltip, trigger: "axis" as const, axisPointer: { type: "shadow" } },
    grid: { top: 12, right: 16, bottom: 8, left: 80, containLabel: false },
    xAxis: {
      type: "value" as const,
      minInterval: 1,
      splitLine,
      axisLabel: chartTextStyle
    },
    yAxis: {
      type: "category" as const,
      data: hasData ? errorTypes.map((e) => e.type) : ["暂无失败"],
      axisTick: { show: false },
      axisLine: { show: false },
      axisLabel: chartTextStyle
    },
    series: [
      {
        type: "bar" as const,
        data: hasData
          ? errorTypes.map((e) => e.count)
          : [{ value: 0, itemStyle: { color: chartNeutral.separatorSoft } }],
        barWidth: 14,
        itemStyle: {
          borderRadius: [0, 6, 6, 0],
          color: hasData
            ? {
                type: "linear" as const,
                x: 0, y: 0, x2: 1, y2: 0,
                colorStops: [
                  { offset: 0, color: chartPalette.redLight },
                  { offset: 1, color: chartPalette.red }
                ]
              }
            : chartNeutral.separatorSoft
        },
        label: {
          show: true,
          position: "right" as const,
          color: chartNeutral.labelSecondary,
          fontSize: 11,
          formatter: (p: { value: number }) => (p.value > 0 ? `${p.value}` : "")
        }
      }
    ]
  };
}

export function buildNotificationScheduleStatusOption(scheduleStatus: {
  enabled: number;
  disabled: number;
}) {
  return {
    aria: { show: true, description: `排期状态：启用 ${scheduleStatus.enabled}，停用 ${scheduleStatus.disabled}。` },
    animationDuration: 420,
    color: [chartPalette.green, chartNeutral.separator],
    tooltip: {
      ...tooltip,
      trigger: "item" as const,
      formatter: (p: { name: string; value: number; percent: number }) =>
        `${p.name} · ${p.value} 个 (${p.percent}%)`
    },
    legend: {
      bottom: 0,
      icon: "circle",
      itemWidth: 8,
      itemHeight: 8,
      textStyle: chartTextStyle
    },
    series: [
      {
        type: "pie" as const,
        radius: ["48%", "72%"],
        center: ["50%", "44%"],
        itemStyle: { borderColor: chartSurface.white, borderWidth: 2 },
        label: {
          show: true,
          position: "center" as const,
          formatter: () => `{a|${scheduleStatus.enabled}}\n{b|启用中}`,
          rich: {
            a: { fontSize: 22, fontWeight: 700, color: chartNeutral.label, lineHeight: 26 },
            b: { fontSize: 11, color: chartNeutral.labelTertiary }
          }
        },
        labelLine: { show: false },
        data: [
          { name: "启用", value: scheduleStatus.enabled },
          { name: "停用", value: scheduleStatus.disabled }
        ]
      }
    ]
  };
}
