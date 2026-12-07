/**
 * Minimal Markdown hardening for values that come from collected Amazon data
 * (product titles, brand names, ASINs, AI output, store rows).
 *
 * The reports in this folder are plain Markdown: they are archived, downloaded as `.md`
 * and rendered to PDF by `report-pdf.ts`. Collected titles are attacker-controlled
 * (a competitor can rename their listing to anything), so a single `|` shifts a table
 * row, an unbalanced `*` / `_` / backtick swallows the rest of the line, and an embedded
 * newline turns the value into its own line — which can start a heading, a list item or
 * a `|` table row. None of that is XSS (the PDF renderer HTML-escapes every character
 * first, and the web UI does not render Markdown), but it does make a report unreadable
 * or misleading.
 *
 * The fix is deliberately narrow: normalise whitespace/line breaks and escape the four
 * structural characters. A *balanced* `**bold**` in a collected title loses its emphasis
 * (it renders as literal `**bold**`), which is the safe direction — report structure is
 * never taken from data.
 *
 * The same function is used for table cells, so `|` and newlines are covered there too.
 */
const LINE_BREAK_AND_CONTROL_CHARS = /[\u0000-\u001f\u007f\u2028\u2029]+/g;
const SPACES = /[ \t\u00a0]+/g;

const MARKDOWN_ESCAPES: ReadonlyArray<readonly [RegExp, string]> = [
  // Backslash first: it is the escape character itself.
  [/\\/g, "\\\\"],
  [/`/g, "\\`"],
  [/\*/g, "\\*"],
  [/_/g, "\\_"],
  [/\|/g, "\\|"]
];

/**
 * Escape one collected value for inline Markdown (list item, paragraph, heading,
 * table cell). Line breaks and control characters collapse to a single space so the
 * value can never introduce a new Markdown line.
 */
export function escapeMarkdownText(value: string): string {
  const normalized = value
    .replace(LINE_BREAK_AND_CONTROL_CHARS, " ")
    .replace(SPACES, " ")
    .trim();
  return MARKDOWN_ESCAPES.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), normalized);
}

/** `escapeMarkdownText` with the existing "missing evidence" placeholder convention. */
export function escapeMarkdownTextOr(value: string | null | undefined, fallback = "-"): string {
  const trimmed = value?.trim();
  return escapeMarkdownText(trimmed ? trimmed : fallback);
}
