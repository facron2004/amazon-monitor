/**
 * Collector error messages come straight from Playwright/Node stack dumps:
 * they carry ANSI colour escapes, embedded local file paths and multi-line
 * "Call log:" traces. Showing them raw in tooltips and summary chips produces
 * garbage glyphs (the escape sequences) and unreadably long strings.
 *
 * These helpers normalise such text for display without throwing away the
 * information operators need to debug (screenshot paths stay visible in the
 * collectors tables; summary surfaces get a truncated first cause).
 */

const ANSI_PATTERN = /\x1b\[[0-9;?]*[A-Za-z]/g;

/** Strip ANSI escape sequences and collapse all whitespace runs to single spaces. */
export function cleanCollectorError(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(ANSI_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * One-line, truncated error summary for chips, badges and tooltips.
 * Keeps the first cause line and drops Playwright's "Call log:" trace.
 */
export function summarizeCollectorError(
  raw: string | null | undefined,
  maxLength = 160
): string {
  const cleaned = cleanCollectorError(raw);
  if (!cleaned) return "";
  const firstCause = cleaned.split(/(?<=\S)\s+[-·]?\s*Call log:/i)[0] ?? cleaned;
  if (firstCause.length <= maxLength) return firstCause;
  return `${firstCause.slice(0, maxLength - 1).trimEnd()}…`;
}
