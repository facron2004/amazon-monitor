/**
 * Tests whether connection-level SQLite pragmas (page cache, mmap, temp store)
 * change the heavy read paths. Each scenario must run in its own process —
 * `--scenario <name>` — otherwise the first run warms the page cache for every
 * later run and the comparison is meaningless.
 *
 * Usage:
 *   node --no-warnings --import tsx scripts/perf/pragma-probe.ts --scenario default
 *   node --no-warnings --import tsx scripts/perf/pragma-probe.ts --scenario cache --repeat 3
 */
import { existsSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { configureDatabase, initSchema } from "../../apps/api/src/store/db.js";
import { createStore } from "../../apps/api/src/store.js";

const argv = process.argv.slice(2);
const value = (flag: string): string | undefined => {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
};
const dbPath = argv.find((item, index) => !item.startsWith("--") && index !== argv.indexOf("--scenario") + 1) ?? "tmp/perf/bench.sqlite";
if (!existsSync(dbPath)) throw new Error(`Database not found: ${dbPath}`);

const scenarios: Record<string, string[]> = {
  default: [],
  temp: ["PRAGMA temp_store = MEMORY"],
  cache: ["PRAGMA cache_size = -65536"],
  mmap: ["PRAGMA mmap_size = 268435456"],
  tuning: ["PRAGMA cache_size = -65536", "PRAGMA mmap_size = 268435456", "PRAGMA temp_store = MEMORY"]
};
const scenarioName = value("--scenario") ?? "default";
const pragmas = scenarios[scenarioName];
if (!pragmas) throw new Error(`Unknown scenario ${scenarioName}; expected one of ${Object.keys(scenarios).join(", ")}`);

const db = new DatabaseSync(dbPath);
configureDatabase(db);
for (const pragma of pragmas) db.exec(pragma);
initSchema(db);
const store = createStore(db);

const date = (
  db.prepare("SELECT MAX(snapshot_date) AS date FROM amazon_bestseller_rank_snapshot").get() as { date: string }
).date;
const categoryId =
  (db.prepare("SELECT id FROM amazon_bestseller_category_monitor ORDER BY id LIMIT 1").get() as { id: number } | undefined)?.id ?? 1;
const keywordId =
  (db.prepare("SELECT id FROM amazon_keyword_monitor ORDER BY id LIMIT 1").get() as { id: number } | undefined)?.id ?? 1;
const orgId = 1;

const workloads: Array<{ name: string; iterations: number; run: () => unknown }> = [
  { name: "getCategoryDetail", iterations: 5, run: () => store.getCategoryDetail(categoryId, date, orgId) },
  { name: "listInsightEvents(day)", iterations: 6, run: () => store.listInsightEvents({ date, limit: 0, orgId }) },
  { name: "listCompetitors", iterations: 8, run: () => store.listCompetitors({ orgId }) },
  { name: "getKeywordRankMatrix", iterations: 8, run: () => store.getKeywordRankMatrix(orgId, date) },
  { name: "getKeywordDetail", iterations: 8, run: () => store.getKeywordDetail(keywordId, date, orgId) },
  { name: "getDashboardOperations", iterations: 8, run: () => store.getDashboardOperationsSummary(orgId, date) }
];

const round = (value: number): number => Math.round(value * 100) / 100;
const result: Record<string, number> = {};
for (const workload of workloads) {
  workload.run();
  const samples: number[] = [];
  for (let index = 0; index < workload.iterations; index += 1) {
    const started = performance.now();
    workload.run();
    samples.push(performance.now() - started);
  }
  samples.sort((left, right) => left - right);
  result[workload.name] = round(samples[Math.floor(samples.length / 2)] ?? 0);
}
db.close();
console.log(JSON.stringify({ scenario: scenarioName, dbPath, date, result }, null, 2));
