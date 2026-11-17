import type { ActionCenterSeries } from "./actionCenterChartTypes";
import { chartNeutral, chartTooltipChrome } from "./chartTheme";

export const chartTextStyle = {
  color: chartNeutral.labelSecondary,
  fontFamily: "Noto Sans SC, Microsoft YaHei, sans-serif",
};

export const actionChartTooltip = {
  backgroundColor: chartTooltipChrome.background,
  borderColor: chartNeutral.separator,
  borderWidth: 1,
  textStyle: { color: chartNeutral.label },
  extraCssText: chartTooltipChrome.shadow,
};

export function formatCompactAxisValue(value: number | string): string {
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue)) return String(value);
  if (Math.abs(numericValue) >= 1000) {
    const compactValue = numericValue / 1000;
    return `${Number.isInteger(compactValue) ? compactValue : compactValue.toFixed(1)}k`;
  }
  return String(numericValue);
}

export type { ActionCenterSeries };
