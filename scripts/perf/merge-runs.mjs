// Merges several bench-api result files into one median run, so a single noisy
// sample cannot inflate or deflate a claimed speedup.
// Usage: node scripts/perf/merge-runs.mjs --out merged.json --label median *.json
import { readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const value = (flag) => {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
};
const outPath = value("--out");
const label = value("--label") ?? "median";
const files = argv.filter(
  (item, index) => !item.startsWith("--") && index !== argv.indexOf("--out") + 1 && index !== argv.indexOf("--label") + 1
);
if (files.length < 1) {
  console.error("Usage: node scripts/perf/merge-runs.mjs --out merged.json [--label name] <run1.json> <run2.json> ...");
  process.exit(1);
}
const runs = files.map((file) => JSON.parse(readFileSync(file, "utf8")));
const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
};
const round = (number) => Math.round(number * 100) / 100;

const names = [...new Set(runs.flatMap((run) => run.endpoints.map((endpoint) => endpoint.name)))];
const endpoints = [];
for (const name of names) {
  const samples = runs.flatMap((run) => run.endpoints.filter((endpoint) => endpoint.name === name));
  if (samples.length === 0) continue;
  const ok = samples.filter((sample) => sample.status >= 200 && sample.status < 300);
  const chosen = ok.length > 0 ? ok : samples;
  endpoints.push({
    ...chosen[0],
    p50Ms: round(median(chosen.map((sample) => sample.p50Ms))),
    p95Ms: round(median(chosen.map((sample) => sample.p95Ms))),
    meanMs: round(median(chosen.map((sample) => sample.meanMs))),
    minMs: round(median(chosen.map((sample) => sample.minMs))),
    maxMs: round(median(chosen.map((sample) => sample.maxMs))),
    bytes: Math.round(median(chosen.map((sample) => sample.bytes))),
    samples: Math.round(median(chosen.map((sample) => sample.samples)))
  });
}

const VIEW_SWITCH_ENDPOINTS = ["collectors.freshness", "collectors.queue-stats", "collectors.worker-status", "dashboard.summary"];
const okEndpoints = endpoints.filter((endpoint) => endpoint.status >= 200 && endpoint.status < 300);
const sum = (list) => round(list.reduce((total, value) => total + value, 0));
const views = new Map();
for (const endpoint of okEndpoints) {
  const current = views.get(endpoint.view) ?? { p50: 0, p95: 0 };
  current.p50 += endpoint.p50Ms;
  current.p95 += endpoint.p95Ms;
  views.set(endpoint.view, current);
}

const merged = {
  label,
  stamp: new Date().toISOString(),
  database: runs[0].database,
  databaseBytes: runs[0].databaseBytes,
  bootMs: round(median(runs.map((run) => run.bootMs))),
  appMountMs: round(median(runs.map((run) => run.appMountMs))),
  iterations: runs[0].iterations,
  warmup: runs[0].warmup,
  dataDate: runs[0].dataDate,
  sourceRuns: files,
  endpoints,
  totals: {
    endpointCount: okEndpoints.length,
    p50SumMs: sum(okEndpoints.map((endpoint) => endpoint.p50Ms)),
    p95SumMs: sum(okEndpoints.map((endpoint) => endpoint.p95Ms)),
    viewSwitchP50Ms: sum(okEndpoints.filter((endpoint) => VIEW_SWITCH_ENDPOINTS.includes(endpoint.name)).map((endpoint) => endpoint.p50Ms))
  },
  views: [...views.entries()]
    .map(([view, entry]) => ({ view, p50SumMs: round(entry.p50), p95SumMs: round(entry.p95) }))
    .sort((left, right) => right.p50SumMs - left.p50SumMs)
};

const output = `${JSON.stringify(merged, null, 2)}\n`;
if (outPath) {
  writeFileSync(outPath, output, "utf8");
  console.log(`wrote ${outPath} (median of ${files.length} runs)`);
} else {
  process.stdout.write(output);
}
