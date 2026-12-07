// Compares two bench-api result files and prints a markdown speedup table.
// Usage: node scripts/perf/compare.mjs <before.json> <after.json> [--out report.md]
import { readFileSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const outIndex = argv.indexOf("--out");
const files = argv.filter(
  (value, index) => !value.startsWith("--") && !(outIndex >= 0 && index === outIndex + 1)
);
if (files.length < 2) {
  console.error("Usage: node scripts/perf/compare.mjs <before.json> <after.json> [--out report.md]");
  process.exit(1);
}
const before = JSON.parse(readFileSync(files[0], "utf8"));
const after = JSON.parse(readFileSync(files[1], "utf8"));
const afterByName = new Map(after.endpoints.map((endpoint) => [endpoint.name, endpoint]));

const ratio = (beforeValue, afterValue) => {
  if (!Number.isFinite(beforeValue) || !Number.isFinite(afterValue) || afterValue <= 0) return null;
  return beforeValue / afterValue;
};
const formatRatio = (value) => (value === null ? "n/a" : `${value >= 10 ? value.toFixed(1) : value.toFixed(2)}x`);

const rows = [];
for (const endpoint of before.endpoints) {
  const next = afterByName.get(endpoint.name);
  if (!next) continue;
  const ok = endpoint.status >= 200 && endpoint.status < 300 && next.status >= 200 && next.status < 300;
  rows.push({
    name: endpoint.name,
    view: endpoint.view,
    beforeP50: endpoint.p50Ms,
    afterP50: next.p50Ms,
    ratio: ok ? ratio(endpoint.p50Ms, next.p50Ms) : null,
    beforeBytes: endpoint.bytes,
    afterBytes: next.bytes,
    byteRatio: ratio(endpoint.bytes, next.bytes)
  });
}
rows.sort((left, right) => (right.beforeP50 ?? 0) - (left.beforeP50 ?? 0));

const measurable = rows.filter((row) => row.ratio !== null);
const lines = [];
lines.push(`# API 基准对比：${before.label} → ${after.label}`);
lines.push("");
lines.push(`- 数据日期：${before.dataDate}；采样：${before.iterations} 次（warmup ${before.warmup}）`);
lines.push(`- 全端点 p50 总和：**${before.totals.p50SumMs}ms → ${after.totals.p50SumMs}ms**（${formatRatio(ratio(before.totals.p50SumMs, after.totals.p50SumMs))}）`);
lines.push(`- 每次切视图必拉的 4 项 p50 合计：**${before.totals.viewSwitchP50Ms}ms → ${after.totals.viewSwitchP50Ms}ms**（${formatRatio(ratio(before.totals.viewSwitchP50Ms, after.totals.viewSwitchP50Ms))}）`);
lines.push(`- 冷启动 initSchema：**${before.bootMs}ms → ${after.bootMs}ms**（含进程内模块加载；分阶段数据见 boot-probe）`);
lines.push("");
lines.push("| 端点 | 视图 | p50 前 | p50 后 | 加速 | 响应字节 前→后 |");
lines.push("| --- | --- | ---: | ---: | ---: | ---: |");
for (const row of rows) {
  lines.push(
    `| ${row.name} | ${row.view} | ${row.beforeP50}ms | ${row.afterP50}ms | ${formatRatio(row.ratio)} | ${row.beforeBytes}→${row.afterBytes} |`
  );
}
const improved = measurable.filter((row) => row.ratio !== null && row.ratio > 1.05).length;
const regressed = measurable.filter((row) => row.ratio !== null && row.ratio < 0.95);
lines.push("");
lines.push(`改善端点 ${improved}/${measurable.length}；退化 ${regressed.length} 个${regressed.length ? `：${regressed.map((row) => row.name).join(", ")}` : ""}。`);
const viewRows = new Map();
for (const row of rows) {
  const current = viewRows.get(row.view) ?? { before: 0, after: 0 };
  current.before += row.beforeP50 ?? 0;
  current.after += row.afterP50 ?? 0;
  viewRows.set(row.view, current);
}
lines.push("");
lines.push("| 视图 | p50 前 | p50 后 | 加速 |");
lines.push("| --- | ---: | ---: | ---: |");
for (const [view, value] of [...viewRows.entries()].sort((left, right) => right[1].before - left[1].before)) {
  lines.push(`| ${view} | ${round(value.before)}ms | ${round(value.after)}ms | ${formatRatio(ratio(value.before, value.after))} |`);
}
const report = `${lines.join("\n")}\n`;
if (outIndex >= 0 && argv[outIndex + 1]) {
  writeFileSync(argv[outIndex + 1], report, "utf8");
  console.log(`wrote ${argv[outIndex + 1]}`);
} else {
  console.log(report);
}

function round(value) {
  return Math.round(value * 100) / 100;
}
