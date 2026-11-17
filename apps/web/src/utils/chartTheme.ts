/**
 * Shared ECharts palette.
 *
 * ECharts needs literal colour strings, so the chart surface cannot read the
 * CSS custom properties directly. This module is the single source of truth
 * for chart colours and mirrors the Apple palette declared in styles/base.css,
 * so charts and chrome stay in the same visual system.
 */

export const chartPalette = {
  blue: "#0071e3",
  blueLight: "#0a84ff",
  blueLighter: "#64d2ff",
  teal: "#30b0c7",
  cyan: "#32ade6",
  orange: "#ff9f0a",
  green: "#34c759",
  greenDeep: "#248a3c",
  red: "#ff3b30",
  redLight: "#ff6961",
  pink: "#ff2d55",
  purple: "#af52de",
  purpleLight: "#bf5af2",
  amberDeep: "#8a5a00",
  gray: "#8e8e93"
} as const;

export const chartNeutral = {
  label: "#1d1d1f",
  labelSecondary: "#6e6e73",
  labelTertiary: "#a1a1a6",
  separator: "#d2d2d7",
  separatorSoft: "#e8e8ed"
} as const;

/** Surface colours used by tooltips, series borders and axis pointers. */
export const chartSurface = {
  white: "#ffffff",
  translucent: "rgba(255, 255, 255, 0.96)",
  translucentStrong: "rgba(255, 255, 255, 0.98)",
  shadow: "rgba(0, 0, 0, 0.12)",
  pointer: "rgba(120, 120, 128, 0.12)"
} as const;

/** Area gradients derived from the Apple accent colours. */
export const chartGradient = {
  blue: ["rgba(0, 113, 227, 0.18)", "rgba(0, 113, 227, 0.02)"],
  orange: ["rgba(255, 159, 10, 0.18)", "rgba(255, 159, 10, 0.02)"],
  green: ["rgba(52, 199, 89, 0.22)", "rgba(52, 199, 89, 0.02)"]
} as const;

/** Shared tooltip chrome so every chart surface reads as one system. */
export const chartTooltipChrome = {
  background: chartSurface.translucent,
  shadow: "box-shadow: 0 18px 36px rgba(0, 0, 0, 0.12); border-radius: 14px;"
} as const;
