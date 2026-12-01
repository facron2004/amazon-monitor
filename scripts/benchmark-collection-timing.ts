/**
 * Measure real keyword collection against Amazon and print the phase split.
 *
 * The collector already logs a per-job summary (pages / cards / detail reads and
 * the list-vs-detail split). This script runs one or more keyword collections
 * with a SINGLE collector instance so cross-job detail-cache reuse is visible:
 * the second keyword should read fewer detail pages when the two keywords share
 * result ASINs. Nothing here writes snapshots, competitors or reports.
 *
 *   npm run diagnose:collection -- --keyword "ice maker" --pages 1
 *   npm run diagnose:collection -- --keywords "ice maker,nugget ice maker" --pages 1
 *
 * Amazon geo-redirects shoppers: the probe defaults to
 * `AMAZON_MARKETPLACE_FIDELITY=warn` so a redirect is reported instead of
 * aborting the measurement (pass `--strict` to keep the production guard).
 */
import { performance } from "node:perf_hooks";
import type { KeywordMonitor } from "@amazon-monitor/shared";
import { PlaywrightAmazonSearchCollector } from "../apps/api/src/amazon/search-collector.js";
import { loadEnv } from "../apps/api/src/notifications/env.js";

interface ProbeOptions {
  keywords: string[];
  pages: number;
  marketplace: string;
  timeoutMs: number;
  strict: boolean;
  /** Detail-page navigation wait mode; omitted keeps the production default. */
  detailWait: "commit" | "domcontentloaded" | "load" | null;
}

const options = parseOptions(process.argv.slice(2));

// Load .env first (whitelisted keys only), then pin the probe-specific knobs so
// the run stays short and a geo redirect reports instead of aborting.
loadEnv();
process.env.AMAZON_COLLECT_TIMEOUT_MS = String(options.timeoutMs);
if (options.detailWait) {
  process.env.AMAZON_COLLECT_DETAIL_WAIT_UNTIL = options.detailWait;
}
if (!options.strict && !process.env.AMAZON_MARKETPLACE_FIDELITY) {
  process.env.AMAZON_MARKETPLACE_FIDELITY = "warn";
}

const collectorLines: string[] = [];
const originalLog = console.log;
const originalWarn = console.warn;
const capture = (line: unknown) => {
  const text = typeof line === "string" ? line : String(line);
  if (text.includes("[Collector]")) collectorLines.push(text);
};
console.log = (...args: unknown[]) => {
  capture(args[0]);
  originalLog(...args);
};
console.warn = (...args: unknown[]) => {
  capture(args[0]);
  originalWarn(...args);
};

interface KeywordResult {
  keyword: string;
  wallMs: number;
  pages: number;
  cards: number;
  missingRating: number;
  missingReviewCount: number;
  withPrice: number;
  withBsr: number;
  withBestsellerRanks: number;
  error: string | null;
  phase: ReturnType<typeof parsePhaseSummary>;
}

const results: KeywordResult[] = [];
const collector = new PlaywrightAmazonSearchCollector();
const date = new Date().toISOString().slice(0, 10);
for (const keyword of options.keywords) {
  const lineFrom = collectorLines.length;
  const startedAt = performance.now();
  const result: KeywordResult = {
    keyword,
    wallMs: 0,
    pages: 0,
    cards: 0,
    missingRating: 0,
    missingReviewCount: 0,
    withPrice: 0,
    withBsr: 0,
    withBestsellerRanks: 0,
    error: null,
    phase: parsePhaseSummary(null)
  };
  try {
    const collected = await collector.collect(buildKeywordMonitor({ ...options, keywords: [keyword] }), date);
    const products = collected.flatMap((page) => page.products);
    result.pages = collected.length;
    result.cards = products.length;
    result.missingRating = products.filter((product) => product.rating === null).length;
    result.missingReviewCount = products.filter((product) => product.reviewCount === null).length;
    result.withPrice = products.filter((product) => product.currentPrice !== null).length;
    result.withBsr = products.filter((product) => product.bsrRank !== null && product.bsrRank !== undefined).length;
    result.withBestsellerRanks = products.filter((product) => (product.bestsellerRanks?.length ?? 0) > 0).length;
  } catch (caught) {
    result.error = caught instanceof Error ? `${caught.name}: ${caught.message.split(/\r?\n/)[0]}` : String(caught);
  } finally {
    result.wallMs = Math.round(performance.now() - startedAt);
    result.phase = parsePhaseSummary(
      collectorLines.slice(lineFrom).find((line) => line.includes(" done in ")) ?? null
    );
    results.push(result);
  }
  if (result.error) break;
}

console.log = originalLog;
console.warn = originalWarn;

originalLog(JSON.stringify({
  options,
  servedMarketplace: options.marketplace,
  results,
  collectorLogs: collectorLines
}, null, 2));

function parseOptions(args: string[]): ProbeOptions {
  const read = (flag: string, fallback: string): string => {
    const index = args.indexOf(flag);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };
  const readNumber = (flag: string, fallback: number): number => {
    const value = Number(read(flag, String(fallback)));
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
  };
  const keywordList = read("--keywords", "");
  const keywords = keywordList
    ? keywordList.split(",").map((value) => value.trim()).filter(Boolean)
    : [read("--keyword", "ice maker")];
  return {
    keywords,
    pages: readNumber("--pages", 1),
    marketplace: read("--marketplace", "amazon.com"),
    timeoutMs: readNumber("--timeout-ms", 45_000),
    strict: args.includes("--strict"),
    detailWait: (() => {
      const value = read("--detail-wait", "");
      return value === "commit" || value === "domcontentloaded" || value === "load" ? value : null;
    })()
  };
}

/** Pull `3/3 pages, 144 cards, 132 details read (list 31.0s, detail 88.2s)` apart. */
function parsePhaseSummary(line: string | null): {
  pagesLabel: string | null;
  cards: number | null;
  details: number | null;
  listMs: number | null;
  detailMs: number | null;
} {
  if (!line) {
    return { pagesLabel: null, cards: null, details: null, listMs: null, detailMs: null };
  }
  return {
    pagesLabel: /(\d+\/\d+) pages/.exec(line)?.[1] ?? null,
    cards: matchNumber(line, /(\d+) cards/),
    details: matchNumber(line, /(\d+) details read/),
    listMs: matchDuration(line, /list ([\d.]+)(ms|s)/),
    detailMs: matchDuration(line, /detail ([\d.]+)(ms|s)/)
  };
}

function matchNumber(line: string, pattern: RegExp): number | null {
  const match = pattern.exec(line);
  return match ? Number(match[1]) : null;
}

function matchDuration(line: string, pattern: RegExp): number | null {
  const match = pattern.exec(line);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  return match[2] === "ms" ? Math.round(value) : Math.round(value * 1000);
}

function buildKeywordMonitor(probe: ProbeOptions): KeywordMonitor {
  const now = new Date().toISOString();
  return {
    id: 0,
    orgId: 1,
    keyword: probe.keywords[0],
    marketplace: probe.marketplace,
    zipCode: process.env.AMAZON_ZIP_CODE ?? "97201",
    language: "en_US",
    categoryTag: null,
    crawlPages: probe.pages,
    priority: "C",
    status: "enabled",
    createdAt: now,
    updatedAt: now,
    lastCollectedAt: null,
    todayStatus: "pending"
  };
}
