import { buildReviewThemes, compareReviewThemes, type ReviewTheme, type ReviewThemeComparisonResult } from "@amazon-monitor/shared";
import { buildCompetitorVocSection } from "./category-pipeline-helpers.js";
import type { Store } from "./store.js";

export interface DailyReportVocInput {
  orgId: number;
  /** ASINs currently ranking for the keyword / category. */
  asins: readonly string[];
  date: string;
}

/**
 * "What buyers complain about the competitors" block for the daily reports.
 *
 * Reuses the same review lexicon as the competitor drawer, so the report and the UI
 * never disagree. Returns an empty string when no competitor reviews were collected
 * — a report should not grow an empty section just because VOC collection is off.
 */
export function buildDailyReportVocSection(store: Store, input: DailyReportVocInput): string {
  const asins = [...new Set(input.asins.filter((asin) => asin.trim().length > 0))];
  if (asins.length === 0) return "";

  const startDate = new Date(new Date(`${input.date}T00:00:00.000Z`).getTime() - 13 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const samples = store.listCompetitorReviewSamples({
    orgId: input.orgId,
    asins,
    startDate,
    limit: 500
  });
  const competitorThemes = buildReviewThemes(
    samples.map((sample) => ({ title: sample.title, body: sample.body, rating: sample.rating }))
  );
  if (competitorThemes.length === 0) return "";

  const ownReviews = store.listProductReviews({ orgId: input.orgId, startDate, limit: 500 });
  const ownThemes = buildReviewThemes(
    ownReviews.map((review) => ({ title: review.title, body: review.body, rating: review.rating }))
  );
  const comparison = compareReviewThemes(ownThemes, competitorThemes);

  return `${buildCompetitorVocSection({
    themes: competitorThemes,
    sampleCount: samples.length,
    asinCount: new Set(samples.map((sample) => sample.asin)).size
  })}\n\n${buildThemeComparisonLines(comparison)}`;
}

/** Markdown lines that turn the theme comparison into two readable conclusions. */
export function buildThemeComparisonLines(comparison: ReviewThemeComparisonResult): string {
  if (comparison.gaps.length === 0 && comparison.advantages.length === 0) {
    return "### 我方对比\n\n- 双方差评主题差异不足 2 条提及，暂无可执行结论。";
  }
  const lines = ["### 我方对比", ""];
  if (comparison.gaps.length > 0) {
    lines.push(
      `- 竞品问题更集中：${comparison.gaps
        .map((gap) => `${gap.label} ×${gap.competitorCount}（我方 ${gap.ownCount}）`)
        .join(" · ")}`
    );
  }
  if (comparison.advantages.length > 0) {
    lines.push(
      `- 我方问题更集中：${comparison.advantages
        .map((gap) => `${gap.label} ×${gap.ownCount}（竞品 ${gap.competitorCount}）`)
        .join(" · ")}`
    );
  }
  return lines.join("\n");
}

export type { ReviewTheme };
