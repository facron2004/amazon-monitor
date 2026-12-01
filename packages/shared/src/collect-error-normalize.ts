/**
 * Normalise a collector error message for grouping.
 *
 * Failure counts are only useful when the same failure groups together, but the
 * messages carry per-run identifiers (ASINs, URLs, page numbers, timestamps,
 * quoted price values). Replace those with placeholders so "Detail rank
 * collection failed for ASIN B0ABC12345" and "... for ASIN B0XYZ98765" become one
 * bucket, while keeping the actionable part of the message intact.
 */
export function normalizeCollectErrorForGrouping(message: string): string {
  const firstLine = (message ?? "").split("\n")[0]?.trim() ?? "";
  if (firstLine.length === 0) return "";
  let normalized = firstLine
    // URLs first (they contain ASIN/query parts).
    .replace(/https?:\/\/\S+/gi, "<url>")
    // Amazon ASINs (10 chars starting with B0) and any remaining long tokens.
    .replace(/\bB0[A-Z0-9]{8}\b/gi, "<asin>")
    .replace(/\bASIN\s+[A-Z0-9]{10}\b/gi, "ASIN <asin>")
    // Quoted values, prices and dates/times vary per run.
    .replace(/"[^"]{1,80}"/g, "\"<value>\"")
    .replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+Z?\b/g, "<timestamp>")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "<date>")
    // Decimal numbers/currencies (prices, ratings) and bare page/count numbers.
    .replace(/(?<![A-Za-z])\d+(?:\.\d+)?(?=\s|$|[,.;)])/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.slice(0, 300);
}
