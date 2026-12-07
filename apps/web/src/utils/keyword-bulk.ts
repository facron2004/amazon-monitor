import type { KeywordMonitorInput, KeywordPriority } from "@amazon-monitor/shared";
import { isAllowedAmazonMarketplace, keywordPriorities } from "@amazon-monitor/shared";

export interface ParsedKeywordRow {
  line: number;
  input: KeywordMonitorInput;
}

export interface ParsedKeywordBatch {
  rows: ParsedKeywordRow[];
  errors: Array<{ line: number; message: string }>;
}

/** Newline/CSV format: keyword[, marketplace[, priority[, zipCode[, crawlPages]]]]. */
export function parseKeywordBatch(source: string): ParsedKeywordBatch {
  const rows: ParsedKeywordRow[] = [];
  const errors: ParsedKeywordBatch["errors"] = [];
  const seen = new Set<string>();
  const lines = source.replaceAll("\r", "").split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (!line) continue;
    const cells = line.split(",").map((cell) => cell.trim());
    if (index === 0 && /^(keyword|关键词)$/i.test(cells[0] ?? "")) continue;
    const keyword = cells[0] ?? "";
    const marketplace = cells[1] || "amazon.com";
    const priority = (cells[2] || "C").toUpperCase();
    const zipCode = cells[3] || null;
    const crawlPages = cells[4] ? Number(cells[4]) : 3;
    if (!keyword || keyword.length > 200) {
      errors.push({ line: index + 1, message: "关键词必填且不超过 200 字符" });
      continue;
    }
    if (!isAllowedAmazonMarketplace(marketplace)) {
      errors.push({ line: index + 1, message: `不支持的站点：${marketplace}` });
      continue;
    }
    if (!keywordPriorities.includes(priority as KeywordPriority)) {
      errors.push({ line: index + 1, message: "优先级必须为 S/A/B/C" });
      continue;
    }
    if (!Number.isInteger(crawlPages) || crawlPages < 1 || crawlPages > 10) {
      errors.push({ line: index + 1, message: "页数必须为 1–10 的整数" });
      continue;
    }
    const key = `${keyword.toLocaleLowerCase()}\u0000${marketplace.toLocaleLowerCase()}`;
    if (seen.has(key)) {
      errors.push({ line: index + 1, message: "同一站点存在重复关键词" });
      continue;
    }
    seen.add(key);
    rows.push({
      line: index + 1,
      input: { keyword, marketplace, priority: priority as KeywordPriority, zipCode, crawlPages, status: "enabled" }
    });
  }
  return { rows: rows.slice(0, 100), errors: errors.concat(rows.length > 100 ? [{ line: lines.length, message: "单次最多添加 100 个关键词" }] : []) };
}
