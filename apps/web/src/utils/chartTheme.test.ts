import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { chartGradient, chartNeutral, chartPalette, chartSurface, chartTooltipChrome } from "./chartTheme";

const utilsDir = fileURLToPath(new URL(".", import.meta.url));

/** Chart modules that build ECharts options and therefore own colour literals. */
const CHART_MODULES = [
  "actionCenterBrandPressure.ts",
  "actionCenterBrandPlaybook.ts",
  "actionCenterBsrTrend.ts",
  "actionCenterChartTheme.ts",
  "actionCenterDriverChartBuilders.ts",
  "actionCenterEvidenceDeltas.ts",
  "actionCenterOverviewChartBuilders.ts",
  "actionCenterPriceTimeline.ts",
  "actionCenterReviewChartBuilders.ts",
  "actionCenterScoreBreakdown.ts",
  "competitorTrendChartOptions.ts",
  "keywordChartOptions.ts",
  "notificationChartOptions.ts",
  "productOperationsChartOptions.ts",
  "reportChartOptions.ts"
] as const;

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const full = value.length === 3 ? value.split("").map((c) => c + c).join("") : value;
  return [
    Number.parseInt(full.slice(0, 2), 16),
    Number.parseInt(full.slice(2, 4), 16),
    Number.parseInt(full.slice(4, 6), 16)
  ];
}

function rgbaToRgb(rgba: string): [number, number, number] {
  const parts = rgba.replace(/rgba?\(/, "").replace(")", "").split(",").map((part) => part.trim());
  return [Number(parts[0]), Number(parts[1]), Number(parts[2])];
}

describe("chart palette", () => {
  it("pins the Apple accent colours used by every chart surface", () => {
    expect(chartPalette.blue).toBe("#0071e3");
    expect(chartPalette.green).toBe("#34c759");
    expect(chartPalette.red).toBe("#ff3b30");
    expect(chartPalette.orange).toBe("#ff9f0a");
    expect(chartPalette.teal).toBe("#30b0c7");
    expect(chartPalette.purple).toBe("#af52de");
    expect(chartPalette.pink).toBe("#ff2d55");
    expect(chartPalette.gray).toBe("#8e8e93");
  });

  it("keeps the neutral ramp aligned with the CSS label colours", () => {
    expect(chartNeutral.label).toBe("#1d1d1f");
    expect(chartNeutral.labelSecondary).toBe("#6e6e73");
    expect(chartNeutral.labelTertiary).toBe("#a1a1a6");
    expect(chartNeutral.separator).toBe("#d2d2d7");
  });

  it("derives area gradients from the same hue as the series they sit under", () => {
    const pairs: Array<[string, string]> = [
      [chartPalette.blue, chartGradient.blue[0]],
      [chartPalette.orange, chartGradient.orange[0]],
      [chartPalette.green, chartGradient.green[0]]
    ];

    for (const [hex, rgba] of pairs) {
      expect(rgbaToRgb(rgba)).toEqual(hexToRgb(hex));
    }
  });

  it("uses one shared tooltip chrome with the neutral shadow and the md radius", () => {
    expect(chartTooltipChrome.background).toBe(chartSurface.translucent);
    expect(chartTooltipChrome.shadow).toContain("rgba(0, 0, 0, 0.12)");
    expect(chartTooltipChrome.shadow).toContain("border-radius: 14px");
  });
});

describe("chart colour discipline", () => {
  it("keeps every chart module free of raw colour literals", () => {
    const offenders: string[] = [];

    for (const moduleName of CHART_MODULES) {
      const source = readFileSync(utilsDir + moduleName, "utf8");
      if (/#[0-9a-fA-F]{3,8}\b|rgba?\(/.test(source)) {
        offenders.push(moduleName);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("makes every chart module read colours from the shared theme module", () => {
    const offenders: string[] = [];

    for (const moduleName of CHART_MODULES) {
      const source = readFileSync(utilsDir + moduleName, "utf8");
      if (!/from "\.\/chartTheme"/.test(source)) {
        offenders.push(moduleName);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("does not drift away from the shared theme module", () => {
    const files = readdirSync(utilsDir).filter((file) => file.endsWith(".ts"));
    expect(files).toContain("chartTheme.ts");
  });
});
