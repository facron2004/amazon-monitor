// Aggregates a V8 .cpuprofile into top self-time functions.
// Usage: node scripts/perf/profile-top.mjs <profile.cpuprofile> [topN]
import { readFileSync } from "node:fs";

const profilePath = process.argv[2];
const topN = Number(process.argv[3] ?? 25);
if (!profilePath) {
  console.error("Usage: node scripts/perf/profile-top.mjs <profile.cpuprofile> [topN]");
  process.exit(1);
}
const profile = JSON.parse(readFileSync(profilePath, "utf8"));
const nodesById = new Map(profile.nodes.map((node) => [node.id, node]));
const selfTime = new Map();
let total = 0;
for (let index = 0; index < profile.samples.length; index += 1) {
  const node = nodesById.get(profile.samples[index]);
  const delta = profile.timeDeltas[index] ?? 0;
  if (!node) continue;
  const frame = node.callFrame;
  const url = (frame.url || "").replace(/^file:\/\/\/E:\/Program\/Amazon\//i, "").replace(/^file:\/\//, "");
  const key = `${frame.functionName || "(anonymous)"} @ ${url}:${frame.lineNumber + 1}`;
  selfTime.set(key, (selfTime.get(key) ?? 0) + delta);
  total += delta;
}
const rows = [...selfTime.entries()]
  .map(([key, micros]) => ({ key, ms: micros / 1000, share: (micros / total) * 100 }))
  .sort((left, right) => right.ms - left.ms)
  .slice(0, topN);

console.log(`total sampled ${(total / 1000).toFixed(1)}ms across ${profile.samples.length} samples\n`);
console.log(`${"self ms".padStart(9)}  ${"share".padStart(6)}  function`);
for (const row of rows) {
  console.log(`${row.ms.toFixed(1).padStart(9)}  ${`${row.share.toFixed(1)}%`.padStart(6)}  ${row.key}`);
}
