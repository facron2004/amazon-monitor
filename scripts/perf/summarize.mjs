// Builds the numbers used in docs/PERFORMANCE_OPTIMIZATION.md from the raw runs.
// Usage: node scripts/perf/summarize.mjs
import { readFileSync, readdirSync } from "node:fs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const before = read("tmp/perf/median-before.json");
const after = read("tmp/perf/median-after.json");
const bootFiles = readdirSync("tmp/perf").filter((name) => name.startsWith("boot-after-"));
const boots = bootFiles.map((name) => read(`tmp/perf/${name}`));
const bootBefore = [741.64, 439.15, 427.61];
const median = (values) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
};
const afterByName = new Map(after.endpoints.map((endpoint) => [endpoint.name, endpoint]));
const rows = before.endpoints
  .map((endpoint) => {
    const next = afterByName.get(endpoint.name);
    return next
      ? {
          name: endpoint.name,
          view: endpoint.view,
          beforeP50: endpoint.p50Ms,
          afterP50: next.p50Ms,
          speedup: Math.round((endpoint.p50Ms / next.p50Ms) * 100) / 100,
          beforeBytes: endpoint.bytes,
          afterBytes: next.bytes
        }
      : null;
  })
  .filter(Boolean)
  .sort((left, right) => right.beforeP50 - left.beforeP50);

const bootAfter = {
  initSchema: median(boots.map((entry) => entry.initSchemaMs)),
  total: median(boots.map((entry) => entry.totalMs)),
  coldFirst: 226.07
};
console.log(JSON.stringify({
  boot: {
    beforeWarmInitSchemaMs: median(bootBefore.slice(1)),
    beforeColdInitSchemaMs: bootBefore[0],
    afterWarmInitSchemaMs: bootAfter.initSchema,
    afterTotalOpenMs: bootAfter.total,
    firstBootAfterUpgradeMs: bootAfter.coldFirst,
    speedup: Math.round((median(bootBefore.slice(1)) / bootAfter.initSchema) * 100) / 100
  },
  totals: {
    beforeP50SumMs: before.totals.p50SumMs,
    afterP50SumMs: after.totals.p50SumMs,
    speedup: Math.round((before.totals.p50SumMs / after.totals.p50SumMs) * 100) / 100,
    beforeViewSwitchP50Ms: before.totals.viewSwitchP50Ms,
    afterViewSwitchP50Ms: after.totals.viewSwitchP50Ms
  },
  rows,
  views: after.views.map((entry) => {
    const previous = before.views.find((view) => view.view === entry.view);
    return {
      view: entry.view,
      beforeP50: previous?.p50SumMs ?? null,
      afterP50: entry.p50SumMs,
      speedup: previous ? Math.round((previous.p50SumMs / entry.p50SumMs) * 100) / 100 : null
    };
  })
}, null, 2));
