/**
 * HTTP latency benchmark for the read APIs the web app calls on view switches.
 *
 * It never touches the production database: the source file is copied into a
 * scratch directory first, the API app is mounted with that copy, a benchmark
 * session is created, and every request is measured against a live HTTP server.
 *
 * Usage:
 *   node --no-warnings --import tsx scripts/perf/bench-api.ts --label baseline
 *   node --no-warnings --import tsx scripts/perf/bench-api.ts --label round1 --iterations 40
 *
 * Output: tmp/perf/results-<label>.json plus a printed summary table.
 */
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { createApiApp } from "../../apps/api/src/server.js";
import { openAppStoreHandle } from "../../apps/api/src/store.js";

interface EndpointSpec {
  name: string;
  path: string;
  /** Larger responses are worth calling out separately in the report. */
  view: string;
}

interface EndpointResult {
  name: string;
  view: string;
  path: string;
  status: number;
  bytes: number;
  samples: number;
  minMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  meanMs: number;
}

interface BenchmarkReport {
  label: string;
  stamp: string;
  database: string;
  databaseBytes: number;
  bootMs: number;
  appMountMs: number;
  iterations: number;
  warmup: number;
  dataDate: string;
  endpoints: EndpointResult[];
  totals: {
    endpointCount: number;
    p50SumMs: number;
    p95SumMs: number;
    /** The three polled collectors calls plus the dashboard summary: every view switch pays these. */
    viewSwitchP50Ms: number;
  };
  views: Array<{ view: string; p50SumMs: number; p95SumMs: number }>;
}

interface BenchArgs {
  label: string;
  iterations: number;
  warmup: number;
  sourceDb: string;
  workDir: string;
  fresh: boolean;
  only: string | null;
}

function parseArgs(argv: string[]): BenchArgs {
  const value = (flag: string): string | undefined => {
    const index = argv.indexOf(flag);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const numberValue = (flag: string, fallback: number): number => {
    const raw = value(flag);
    const parsed = raw === undefined ? Number.NaN : Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
  };
  return {
    label: value("--label") ?? "run",
    iterations: numberValue("--iterations", 25),
    warmup: numberValue("--warmup", 3),
    sourceDb: value("--db") ?? "data/amazon-monitor.sqlite",
    workDir: value("--work-dir") ?? "tmp/perf",
    fresh: argv.includes("--fresh"),
    only: value("--only") ?? null
  };
}

function copyDatabase(source: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = `${source}${suffix}`;
    if (existsSync(sidecar)) copyFileSync(sidecar, `${target}${suffix}`);
  }
}

/** Latest business date that actually carries snapshot data, so the benchmark measures real rows. */
function detectDataDate(dbPath: string): string {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db
      .prepare(
        `SELECT MAX(snapshot_date) AS date FROM (
           SELECT MAX(snapshot_date) AS snapshot_date FROM amazon_keyword_serp_snapshot
           UNION ALL
           SELECT MAX(snapshot_date) AS snapshot_date FROM amazon_bestseller_rank_snapshot
           UNION ALL
           SELECT MAX(event_date) AS snapshot_date FROM insight_events
         )`
      )
      .get() as { date?: string | null } | undefined;
    return row?.date ?? new Date().toISOString().slice(0, 10);
  } finally {
    db.close();
  }
}

/** Real row ids so detail endpoints hit populated rows instead of returning 404. */
function detectIds(dbPath: string): { keywordId: number; categoryId: number } {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const keyword = db.prepare("SELECT id FROM amazon_keyword_monitor ORDER BY id LIMIT 1").get() as
      | { id: number }
      | undefined;
    const category = db
      .prepare("SELECT id FROM amazon_bestseller_category_monitor ORDER BY id LIMIT 1")
      .get() as { id: number } | undefined;
    return { keywordId: keyword?.id ?? 1, categoryId: category?.id ?? 1 };
  } finally {
    db.close();
  }
}

function endpointSpecs(date: string, ids: { keywordId: number; categoryId: number }): EndpointSpec[] {
  return [
    // Every view switch pays this bundle.
    { view: "shell", name: "collectors.freshness", path: "/api/collectors/freshness" },
    { view: "shell", name: "collectors.queue-stats", path: "/api/collectors/queue-stats" },
    { view: "shell", name: "collectors.worker-status", path: "/api/collectors/worker-status" },
    // Overview
    { view: "overview", name: "dashboard.summary", path: `/api/dashboard/summary?date=${date}` },
    { view: "overview", name: "insight-events.trend", path: `/api/insight-events/trend?date=${date}&days=7` },
    { view: "overview", name: "reports.daily-archive", path: `/api/reports/daily/archive?date=${date}` },
    // Keywords
    { view: "keywords", name: "keywords.list", path: "/api/keywords" },
    { view: "keywords", name: "keywords.detail", path: `/api/keywords/${ids.keywordId}/detail?date=${date}` },
    { view: "keywords", name: "keywords.rank-matrix", path: `/api/keywords/rank-matrix?date=${date}` },
    // Categories
    { view: "categories", name: "categories.list", path: "/api/categories" },
    { view: "categories", name: "categories.detail", path: `/api/categories/${ids.categoryId}/detail?date=${date}` },
    { view: "categories", name: "bsr.history", path: "/api/bsr/history?limit=500" },
    // Action center
    { view: "action-center", name: "insight-events.list", path: `/api/insight-events?date=${date}&limit=50` },
    { view: "action-center", name: "insight-events.review-due", path: `/api/insight-events/review-due?date=${date}` },
    { view: "action-center", name: "asin-watch-states", path: "/api/asin-watch-states" },
    // Competitors / alerts
    { view: "competitors", name: "competitors.list", path: "/api/competitors" },
    { view: "competitors", name: "competitors.kpis", path: "/api/competitors/kpis" },
    { view: "alerts", name: "alerts.list", path: `/api/alerts?date=${date}&limit=200` },
    // Collectors center
    { view: "collectors", name: "collectors.overview", path: "/api/collectors/overview" },
    { view: "collectors", name: "collectors.logs.page", path: "/api/collectors/logs/page?limit=50&offset=0" },
    { view: "collectors", name: "collectors.jobs", path: "/api/collectors/jobs?limit=50&offset=0" },
    { view: "collectors", name: "collectors.duration-trend", path: "/api/collectors/duration-trend?days=30" },
    { view: "collectors", name: "collectors.throughput", path: "/api/collectors/throughput?days=30" },
    { view: "collectors", name: "collectors.keyword-coverage", path: "/api/collectors/keyword-coverage?days=30" },
    { view: "collectors", name: "collectors.failure-summary", path: "/api/collectors/failure-summary?days=30" },
    // Shell-level lists used by the sidebar / task views.
    { view: "tasks", name: "tasks.list", path: "/api/tasks" },
    { view: "products", name: "products.list", path: "/api/products" },
    { view: "data-sources", name: "data-sources.list", path: "/api/data-sources" }
  ];
}

const VIEW_SWITCH_ENDPOINTS = [
  "collectors.freshness",
  "collectors.queue-stats",
  "collectors.worker-status",
  "dashboard.summary"
];

async function measure(
  baseUrl: string,
  cookie: string,
  spec: EndpointSpec,
  warmup: number,
  iterations: number
): Promise<EndpointResult> {
  const samples: number[] = [];
  let status = 0;
  let bytes = 0;
  for (let index = 0; index < warmup + iterations; index += 1) {
    const started = performance.now();
    const response = await fetch(`${baseUrl}${spec.path}`, {
      headers: { cookie, accept: "application/json" }
    });
    const body = await response.text();
    const elapsed = performance.now() - started;
    if (index >= warmup) samples.push(elapsed);
    status = response.status;
    bytes = Buffer.byteLength(body);
  }
  samples.sort((left, right) => left - right);
  const pick = (fraction: number): number => samples[Math.min(samples.length - 1, Math.floor(samples.length * fraction))] ?? 0;
  const round = (value: number): number => Math.round(value * 100) / 100;
  const mean = samples.reduce((sum, value) => sum + value, 0) / Math.max(samples.length, 1);
  return {
    name: spec.name,
    view: spec.view,
    path: spec.path,
    status,
    bytes,
    samples: samples.length,
    minMs: round(samples[0] ?? 0),
    p50Ms: round(pick(0.5)),
    p95Ms: round(pick(0.95)),
    maxMs: round(samples[samples.length - 1] ?? 0),
    meanMs: round(mean)
  };
}

function summarize(report: Omit<BenchmarkReport, "totals" | "views">): Pick<BenchmarkReport, "totals" | "views"> {
  const ok = report.endpoints.filter((endpoint) => endpoint.status >= 200 && endpoint.status < 300);
  const byView = new Map<string, { p50: number; p95: number }>();
  for (const endpoint of ok) {
    const current = byView.get(endpoint.view) ?? { p50: 0, p95: 0 };
    current.p50 += endpoint.p50Ms;
    current.p95 += endpoint.p95Ms;
    byView.set(endpoint.view, current);
  }
  const round = (value: number): number => Math.round(value * 100) / 100;
  return {
    totals: {
      endpointCount: ok.length,
      p50SumMs: round(ok.reduce((sum, endpoint) => sum + endpoint.p50Ms, 0)),
      p95SumMs: round(ok.reduce((sum, endpoint) => sum + endpoint.p95Ms, 0)),
      viewSwitchP50Ms: round(
        ok
          .filter((endpoint) => VIEW_SWITCH_ENDPOINTS.includes(endpoint.name))
          .reduce((sum, endpoint) => sum + endpoint.p50Ms, 0)
      )
    },
    views: [...byView.entries()]
      .map(([view, value]) => ({ view, p50SumMs: round(value.p50), p95SumMs: round(value.p95) }))
      .sort((left, right) => right.p50SumMs - left.p50SumMs)
  };
}

function printTable(report: BenchmarkReport): void {
  const rows = [...report.endpoints]
    .filter((endpoint) => endpoint.status >= 200 && endpoint.status < 300)
    .sort((left, right) => right.p50Ms - left.p50Ms);
  const width = Math.max(...rows.map((row) => row.name.length), 10);
  console.log(`\n=== ${report.label} (${report.iterations} samples, data date ${report.dataDate}) ===`);
  console.log(`boot ${report.bootMs}ms | app mount ${report.appMountMs}ms`);
  console.log(`${"endpoint".padEnd(width)}  ${"p50".padStart(9)}  ${"p95".padStart(9)}  ${"bytes".padStart(9)}  status`);
  for (const row of rows) {
    console.log(
      `${row.name.padEnd(width)}  ${`${row.p50Ms}ms`.padStart(9)}  ${`${row.p95Ms}ms`.padStart(9)}  ${String(row.bytes).padStart(9)}  ${row.status}`
    );
  }
  const failed = report.endpoints.filter((endpoint) => endpoint.status < 200 || endpoint.status >= 300);
  if (failed.length > 0) {
    console.log(`\n!! ${failed.length} endpoint(s) did not return 2xx:`);
    for (const row of failed) console.log(`   ${row.name} -> ${row.status} (${row.path})`);
  }
  console.log(`\ntotal p50 ${report.totals.p50SumMs}ms | total p95 ${report.totals.p95SumMs}ms | view-switch p50 ${report.totals.viewSwitchP50Ms}ms`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const sourceDb = resolve(args.sourceDb);
  if (!existsSync(sourceDb)) throw new Error(`Source database not found: ${sourceDb}`);
  const workDir = resolve(args.workDir);
  const benchDb = join(workDir, "bench.sqlite");
  if (args.fresh || !existsSync(benchDb) || statSync(sourceDb).mtimeMs > statSync(benchDb).mtimeMs) {
    copyDatabase(sourceDb, benchDb);
  }
  const dataDate = detectDataDate(benchDb);
  const ids = detectIds(benchDb);

  const bootStarted = performance.now();
  const handle = openAppStoreHandle(benchDb);
  const bootMs = Math.round((performance.now() - bootStarted) * 100) / 100;

  const users = handle.store.listUsers();
  if (users.length === 0) throw new Error("Benchmark database has no users; run against a bootstrapped database.");
  const sessionUser = users[0];
  const session = handle.store.createSession({
    userId: sessionUser.id,
    expiresAt: new Date(Date.now() + 6 * 60 * 60 * 1000).toISOString()
  });
  const cookie = `amazon_monitor_session=${encodeURIComponent(session.token)}`;

  const mountStarted = performance.now();
  const app = createApiApp(handle.store);
  const server: Server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  const appMountMs = Math.round((performance.now() - mountStarted) * 100) / 100;
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const specs = endpointSpecs(dataDate, ids).filter(
    (spec) => args.only === null || spec.name.includes(args.only)
  );
  const endpoints: EndpointResult[] = [];
  try {
    for (const spec of specs) {
      endpoints.push(await measure(baseUrl, cookie, spec, args.warmup, args.iterations));
    }
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    handle.close();
  }

  const partial: Omit<BenchmarkReport, "totals" | "views"> = {
    label: args.label,
    stamp: new Date().toISOString(),
    database: sourceDb,
    databaseBytes: statSync(benchDb).size,
    bootMs,
    appMountMs,
    iterations: args.iterations,
    warmup: args.warmup,
    dataDate,
    endpoints
  };
  const report: BenchmarkReport = { ...partial, ...summarize(partial) };
  const outputPath = join(workDir, `results-${args.label}.json`);
  writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  printTable(report);
  console.log(`\nwrote ${outputPath}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
