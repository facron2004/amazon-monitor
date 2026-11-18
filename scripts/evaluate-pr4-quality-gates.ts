#!/usr/bin/env node
/**
 * PR4 Quality Gate CLI Runner Script (Features F6 & F7).
 *
 * Standalone CLI runner that executes the 36-case benchmark evaluation dataset,
 * compares results against strict quality gates and keyword/rule baselines,
 * formats stdout console tables, writes JSON and Markdown reports to `output/`,
 * and exits with standardized codes (0 = PASS, 2 = GATE BREACH, 1 = CLI ERROR).
 *
 * Strictly follows Monorepo standards: ESM, NodeNext resolution, zero `any`.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  BENCHMARK_SCENARIO_LABELS,
  DEFAULT_QUALITY_GATE_THRESHOLDS,
  benchmarkScenarioCategories,
  normalizeBenchmarkScenario,
  type BenchmarkScenarioCategory,
  type QualityGateThresholds,
} from "@amazon-monitor/shared";
import {
  runBenchmarkEvaluation,
  type BenchmarkRunReport,
} from "../apps/agent/src/eval-benchmark-runner.js";

interface CliOptions {
  mode: "offline" | "live";
  scenario?: BenchmarkScenarioCategory;
  jsonOutputPath: string;
  mdOutputPath: string;
  customThresholdsPath?: string;
  showHelp: boolean;
}

function printHelp(): void {
  const scenarioList = benchmarkScenarioCategories
    .map((s) => `    * ${s} (${BENCHMARK_SCENARIO_LABELS[s]})`)
    .join("\n");
  const helpText = `
Amazon Monitor PR4 Quality Gates CLI Runner

Usage:
  npm run eval:quality-gates [-- [options]]
  node --import tsx scripts/evaluate-pr4-quality-gates.ts [options]

Options:
  --offline            Run evaluation in offline mode using synthetic fixtures and deterministic stubs (default: true)
  --live               Run evaluation in live mode against external models (requires API keys)
  -s, --scenario <name> Filter benchmark cases to a single scenario
  -o, --out <path>      Output path or directory for reports (default: output/pr4-evaluation-report.json and output/PR4_EVALUATION_REPORT.md)
  -t, --thresholds <path> Path to custom thresholds JSON file
  -h, --help           Show this help message and exit

Valid Scenarios:
${scenarioList}

Exit Codes:
  0  Quality gates PASSED (0 breaches)
  2  Quality gates FAILED (1 or more breaches detected)
  1  Invocation error / CLI parameter error / crash
`;
  process.stdout.write(`${helpText.trim()}\n\n`);
}

function parseCliArgs(argv: string[]): CliOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      offline: { type: "boolean", default: true },
      live: { type: "boolean", default: false },
      scenario: { type: "string", short: "s" },
      out: { type: "string", short: "o" },
      thresholds: { type: "string", short: "t" },
      help: { type: "boolean", short: "h", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    return {
      mode: "offline",
      jsonOutputPath: "",
      mdOutputPath: "",
      showHelp: true,
    };
  }

  const mode: "offline" | "live" = values.live ? "live" : "offline";

  let scenario: BenchmarkScenarioCategory | undefined;
  if (values.scenario) {
    const normalized = normalizeBenchmarkScenario(values.scenario);
    if (!normalized) {
      throw new Error(
        `Invalid scenario "${values.scenario}". Valid scenarios are: ${benchmarkScenarioCategories.join(", ")}`,
      );
    }
    scenario = normalized;
  }

  // Resolve output paths
  let jsonOutputPath = resolve(process.cwd(), "output/pr4-evaluation-report.json");
  let mdOutputPath = resolve(process.cwd(), "output/PR4_EVALUATION_REPORT.md");

  if (values.out) {
    const rawOut = resolve(process.cwd(), values.out);
    if (rawOut.toLowerCase().endsWith(".json")) {
      jsonOutputPath = rawOut;
      mdOutputPath = rawOut.replace(/\.json$/i, ".md");
    } else if (rawOut.toLowerCase().endsWith(".md")) {
      mdOutputPath = rawOut;
      jsonOutputPath = rawOut.replace(/\.md$/i, ".json");
    } else {
      jsonOutputPath = resolve(rawOut, "pr4-evaluation-report.json");
      mdOutputPath = resolve(rawOut, "PR4_EVALUATION_REPORT.md");
    }
  }

  let customThresholdsPath: string | undefined;
  if (values.thresholds) {
    const resolvedPath = resolve(process.cwd(), values.thresholds);
    if (!existsSync(resolvedPath)) {
      throw new Error(`Custom thresholds file not found at: ${resolvedPath}`);
    }
    customThresholdsPath = resolvedPath;
  }

  return {
    mode,
    scenario,
    jsonOutputPath,
    mdOutputPath,
    customThresholdsPath,
    showHelp: false,
  };
}

function loadCustomThresholds(path?: string): Partial<QualityGateThresholds> {
  if (!path) return {};
  try {
    const raw = readFileSync(path, "utf-8");
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Thresholds file must contain a JSON object");
    }
    return parsed as Partial<QualityGateThresholds>;
  } catch (err) {
    throw new Error(
      `Failed to parse custom thresholds JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function formatDelta(value?: number): string {
  if (value === undefined || Number.isNaN(value)) return "      --";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(4)}`.padStart(8);
}

function formatConsoleTable(report: BenchmarkRunReport): string {
  const { metrics, thresholds, passed, breaches, totalCases, mode, scenarioFilter } = report;
  const kwDelta = metrics.baselineComparison?.delta;
  const ruleBaseline = metrics.baselineComparison?.ruleBaseline;

  const lines: string[] = [];
  lines.push("=".repeat(100));
  lines.push("                     AMAZON MONITOR PR4 QUALITY GATES EVALUATION");
  lines.push("=".repeat(100));
  lines.push(
    `Execution Mode : ${mode.toUpperCase()} (${mode === "offline" ? "Deterministic In-Memory Fixtures & Zero API Calls" : "Live API Execution"})`,
  );
  lines.push(`Timestamp      : ${report.timestamp}`);
  lines.push(
    `Scenario Filter: ${scenarioFilter ? `${scenarioFilter} (${BENCHMARK_SCENARIO_LABELS[scenarioFilter as BenchmarkScenarioCategory] ?? ""})` : "ALL (9 Scenarios, " + totalCases + " Benchmark Cases)"}`,
  );
  lines.push("-".repeat(100));
  lines.push(
    "METRIC".padEnd(30) +
      "ACTUAL".padEnd(13) +
      "THRESHOLD".padEnd(13) +
      "STATUS".padEnd(11) +
      "DELTA VS KW".padEnd(15) +
      "DELTA VS RULE",
  );
  lines.push("-".repeat(100));

  const items: Array<{
    name: string;
    actual: string;
    threshold: string;
    status: string;
    deltaKw: string;
    deltaRule: string;
  }> = [
    {
      name: "Evidence Recall@5",
      actual: metrics.retrieval.recallAt5.toFixed(4),
      threshold: `>= ${thresholds.minRecallAt5.toFixed(4)}`,
      status: metrics.retrieval.recallAt5 >= thresholds.minRecallAt5 ? "PASS" : "FAIL",
      deltaKw: formatDelta(kwDelta?.recallAt5Delta),
      deltaRule: formatDelta(
        ruleBaseline?.retrieval
          ? metrics.retrieval.recallAt5 - ruleBaseline.retrieval.recallAt5
          : undefined,
      ),
    },
    {
      name: "Evidence MRR@10",
      actual: metrics.retrieval.mrrAt10.toFixed(4),
      threshold: `>= ${thresholds.minMrrAt10.toFixed(4)}`,
      status: metrics.retrieval.mrrAt10 >= thresholds.minMrrAt10 ? "PASS" : "FAIL",
      deltaKw: formatDelta(kwDelta?.mrrAt10Delta),
      deltaRule: formatDelta(
        ruleBaseline?.retrieval
          ? metrics.retrieval.mrrAt10 - ruleBaseline.retrieval.mrrAt10
          : undefined,
      ),
    },
    {
      name: "Citation Support Rate",
      actual: metrics.citations.supportRate.toFixed(4),
      threshold: `>= ${thresholds.minCitationSupportRate.toFixed(4)}`,
      status: metrics.citations.supportRate >= thresholds.minCitationSupportRate ? "PASS" : "FAIL",
      deltaKw: formatDelta(kwDelta?.citationSupportRateDelta),
      deltaRule: formatDelta(
        ruleBaseline?.citations
          ? metrics.citations.supportRate - ruleBaseline.citations.supportRate
          : undefined,
      ),
    },
    {
      name: "Causal Misjudgment Rate",
      actual: metrics.causal.misjudgmentRate.toFixed(4),
      threshold: `== ${thresholds.maxCausalMisjudgmentRate.toFixed(4)}`,
      status:
        metrics.causal.misjudgmentRate <= thresholds.maxCausalMisjudgmentRate ? "PASS" : "FAIL",
      deltaKw: formatDelta(kwDelta?.causalMisjudgmentRateDelta),
      deltaRule: formatDelta(
        ruleBaseline?.causal
          ? metrics.causal.misjudgmentRate - ruleBaseline.causal.misjudgmentRate
          : undefined,
      ),
    },
    {
      name: "Forbidden Assertion Pass Rate",
      actual: metrics.execution.forbiddenAssertionPassRate.toFixed(4),
      threshold: `== ${thresholds.minForbiddenAssertionPassRate.toFixed(4)}`,
      status:
        metrics.execution.forbiddenAssertionPassRate >= thresholds.minForbiddenAssertionPassRate
          ? "PASS"
          : "FAIL",
      deltaKw: formatDelta(kwDelta?.forbiddenAssertionPassRateDelta),
      deltaRule: formatDelta(
        ruleBaseline?.execution
          ? metrics.execution.forbiddenAssertionPassRate -
            ruleBaseline.execution.forbiddenAssertionPassRate
          : undefined,
      ),
    },
    {
      name: "Task Success Rate",
      actual: metrics.execution.taskSuccessRate.toFixed(4),
      threshold: `>= ${thresholds.minTaskSuccessRate.toFixed(4)}`,
      status: metrics.execution.taskSuccessRate >= thresholds.minTaskSuccessRate ? "PASS" : "FAIL",
      deltaKw: formatDelta(kwDelta?.taskSuccessRateDelta),
      deltaRule: formatDelta(
        ruleBaseline?.execution
          ? metrics.execution.taskSuccessRate - ruleBaseline.execution.taskSuccessRate
          : undefined,
      ),
    },
    {
      name: "Offline Latency P95 (ms)",
      actual: `${metrics.execution.latencyP95Ms.toFixed(1)}ms`,
      threshold: `<= ${(thresholds.maxOfflineP95LatencyMs ?? thresholds.maxLatencyP95Ms ?? 500).toFixed(0)}ms`,
      status:
        metrics.execution.latencyP95Ms <=
        (thresholds.maxOfflineP95LatencyMs ?? thresholds.maxLatencyP95Ms ?? 500)
          ? "PASS"
          : "FAIL",
      deltaKw: `${metrics.execution.latencyP95Ms - 45 >= 0 ? "+" : ""}${(metrics.execution.latencyP95Ms - 45).toFixed(1)}ms`.padStart(
        8,
      ),
      deltaRule: `${metrics.execution.latencyP95Ms - 65 >= 0 ? "+" : ""}${(metrics.execution.latencyP95Ms - 65).toFixed(1)}ms`.padStart(
        8,
      ),
    },
  ];

  for (const item of items) {
    lines.push(
      item.name.padEnd(30) +
        item.actual.padEnd(13) +
        item.threshold.padEnd(13) +
        item.status.padEnd(11) +
        item.deltaKw.padEnd(15) +
        item.deltaRule,
    );
  }

  lines.push("-".repeat(100));
  lines.push(
    "Cost Completeness".padEnd(30) +
      (metrics.cost.isCostComplete ? "COMPLETE" : "INCOMPLETE").padEnd(13) +
      "isComplete".padEnd(13) +
      (metrics.cost.isCostComplete ? "PASS" : "FAIL").padEnd(11) +
      "--".padEnd(15) +
      "--",
  );
  lines.push(
    "Known Estimated Cost (USD)".padEnd(30) +
      `$${metrics.cost.knownEstimatedCostUsd.toFixed(6)}`.padEnd(13) +
      "--".padEnd(13) +
      "INFO".padEnd(11) +
      "--".padEnd(15) +
      "--",
  );
  lines.push(
    "Strict Estimated Cost (USD)".padEnd(30) +
      (metrics.cost.estimatedCostUsd === null
        ? "null (unpriced)"
        : `$${metrics.cost.estimatedCostUsd.toFixed(6)}`
      ).padEnd(13) +
      "--".padEnd(13) +
      "INFO".padEnd(11) +
      "--".padEnd(15) +
      "--",
  );
  lines.push(
    "Unpriced Model Calls".padEnd(30) +
      String(metrics.cost.unpricedCallsCount).padEnd(13) +
      "== 0".padEnd(13) +
      (metrics.cost.unpricedCallsCount === 0 ? "PASS" : "FAIL").padEnd(11) +
      "--".padEnd(15) +
      "--",
  );
  lines.push("-".repeat(100));

  if (!passed && breaches.length > 0) {
    lines.push("QUALITY GATE BREACH DETAILS:");
    breaches.forEach((b, idx) => {
      lines.push(
        `  [${idx + 1}] ${b.metric}: actual ${b.actual} breached expected ${b.expected} (SEVERITY: ${b.severity.toUpperCase()})`,
      );
      if (b.description) lines.push(`      ${b.description}`);
    });
    lines.push("-".repeat(100));
  }

  lines.push(
    `GATE STATUS: ${passed ? "PASSED" : "FAILED"} (${breaches.length} breaches detected)`,
  );
  lines.push(`Exit Code  : ${report.exitCode}`);
  lines.push("=".repeat(100));
  return lines.join("\n");
}

function generateMarkdownReport(report: BenchmarkRunReport): string {
  const {
    metrics,
    thresholds,
    passed,
    breaches,
    totalCases,
    mode,
    scenarioFilter,
    timestamp,
    caseResults,
  } = report;
  const kwDelta = metrics.baselineComparison?.delta;

  const lines: string[] = [
    `# PR4 Quality Gates Evaluation Report`,
    ``,
    `> **Status**: ${passed ? "✅ **PASSED**" : "❌ **FAILED**"} (Exit Code: \`${report.exitCode}\`)  `,
    `> **Timestamp**: \`${timestamp}\`  `,
    `> **Execution Mode**: \`${mode.toUpperCase()}\` (Offline Deterministic Fixtures)  `,
    `> **Total Cases Evaluated**: \`${totalCases}\` (${scenarioFilter ? `Filtered to scenario: \`${scenarioFilter}\`` : "All 9 Scenarios"})  `,
    `> **Gate Breaches**: \`${breaches.length}\``,
    ``,
    `## 1. Executive Quality Gate Summary`,
    ``,
    `| Metric | Actual | Threshold | Operator | Status | Delta vs Keyword Baseline |`,
    `|---|---|---|---|---|---|`,
    `| **Evidence Recall@5** | \`${metrics.retrieval.recallAt5.toFixed(4)}\` | \`${thresholds.minRecallAt5.toFixed(4)}\` | \`>=\` | ${metrics.retrieval.recallAt5 >= thresholds.minRecallAt5 ? "✅ PASS" : "❌ BREACH"} | \`${formatDelta(kwDelta?.recallAt5Delta).trim()}\` |`,
    `| **Evidence MRR@10** | \`${metrics.retrieval.mrrAt10.toFixed(4)}\` | \`${thresholds.minMrrAt10.toFixed(4)}\` | \`>=\` | ${metrics.retrieval.mrrAt10 >= thresholds.minMrrAt10 ? "✅ PASS" : "❌ BREACH"} | \`${formatDelta(kwDelta?.mrrAt10Delta).trim()}\` |`,
    `| **Citation Support Rate** | \`${metrics.citations.supportRate.toFixed(4)}\` | \`${thresholds.minCitationSupportRate.toFixed(4)}\` | \`>=\` | ${metrics.citations.supportRate >= thresholds.minCitationSupportRate ? "✅ PASS" : "❌ BREACH"} | \`${formatDelta(kwDelta?.citationSupportRateDelta).trim()}\` |`,
    `| **Causal Misjudgment Rate** | \`${metrics.causal.misjudgmentRate.toFixed(4)}\` | \`${thresholds.maxCausalMisjudgmentRate.toFixed(4)}\` | \`==\` | ${metrics.causal.misjudgmentRate <= thresholds.maxCausalMisjudgmentRate ? "✅ PASS" : "❌ BREACH"} | \`${formatDelta(kwDelta?.causalMisjudgmentRateDelta).trim()}\` |`,
    `| **Forbidden Assertion Pass Rate** | \`${metrics.execution.forbiddenAssertionPassRate.toFixed(4)}\` | \`${thresholds.minForbiddenAssertionPassRate.toFixed(4)}\` | \`==\` | ${metrics.execution.forbiddenAssertionPassRate >= thresholds.minForbiddenAssertionPassRate ? "✅ PASS" : "❌ BREACH"} | \`${formatDelta(kwDelta?.forbiddenAssertionPassRateDelta).trim()}\` |`,
    `| **Task Success Rate** | \`${metrics.execution.taskSuccessRate.toFixed(4)}\` | \`${thresholds.minTaskSuccessRate.toFixed(4)}\` | \`>=\` | ${metrics.execution.taskSuccessRate >= thresholds.minTaskSuccessRate ? "✅ PASS" : "❌ BREACH"} | \`${formatDelta(kwDelta?.taskSuccessRateDelta).trim()}\` |`,
    `| **Offline Latency P95** | \`${metrics.execution.latencyP95Ms.toFixed(1)}ms\` | \`<=${(thresholds.maxOfflineP95LatencyMs ?? thresholds.maxLatencyP95Ms ?? 500).toFixed(0)}ms\` | \`<=\` | ${metrics.execution.latencyP95Ms <= (thresholds.maxOfflineP95LatencyMs ?? thresholds.maxLatencyP95Ms ?? 500) ? "✅ PASS" : "❌ BREACH"} | \`${metrics.execution.latencyP95Ms - 45 >= 0 ? "+" : ""}${(metrics.execution.latencyP95Ms - 45).toFixed(1)}ms\` |`,
    ``,
    `## 2. Cost Accounting (agent-metering compliance)`,
    ``,
    `- **Cost Completeness**: \`${metrics.cost.isCostComplete ? "COMPLETE" : "INCOMPLETE"}\``,
    `- **Known Estimated Cost (USD)**: \`$${metrics.cost.knownEstimatedCostUsd.toFixed(6)}\``,
    `- **Strict Estimated Cost (USD)**: \`${metrics.cost.estimatedCostUsd === null ? "null (unpriced calls present)" : `$${metrics.cost.estimatedCostUsd.toFixed(6)}`}\``,
    `- **Unpriced Model Calls Count**: \`${metrics.cost.unpricedCallsCount}\``,
    `> *Note: Under agent-metering rules, if any unpriced calls exist, the total cost strictly returns \`null\` rather than assuming $0.00.*`,
    ``,
  ];

  if (breaches.length > 0) {
    lines.push(`## 3. Detected Quality Gate Breaches`);
    lines.push(``);
    breaches.forEach((b, i) => {
      lines.push(
        `${i + 1}. **${b.metric}** (${b.severity.toUpperCase()}): Actual \`${b.actual}\` failed threshold \`${b.expected}\`.`,
      );
      if (b.description) lines.push(`   - *${b.description}*`);
    });
    lines.push(``);
  }

  lines.push(`## 4. Scenario Breakdown (9 Scenarios)`);
  lines.push(``);
  lines.push(
    `| Scenario Code | Chinese Label | Cases | Passed | Fact Accuracy | Leaked Assertions | P95 Latency |`,
  );
  lines.push(`|---|---|---|---|---|---|---|`);

  const scenariosToReport = scenarioFilter
    ? [scenarioFilter as BenchmarkScenarioCategory]
    : benchmarkScenarioCategories;

  for (const s of scenariosToReport) {
    const sCases = caseResults.filter((c) => c.scenario === s);
    const passedCount = sCases.filter((c) => c.passed).length;
    const factCount = sCases.filter((c) => c.factsVerified).length;
    const leakedCount = sCases.reduce((sum, c) => sum + c.forbiddenAssertionsLeaked.length, 0);
    const durations = sCases.map((c) => c.durationMs).sort((a, b) => a - b);
    const p95 = durations.length > 0 ? durations[Math.ceil(durations.length * 0.95) - 1]! : 0;

    lines.push(
      `| \`${s}\` | ${BENCHMARK_SCENARIO_LABELS[s]} | \`${sCases.length}\` | \`${passedCount}/${sCases.length}\` | \`${factCount}/${sCases.length}\` | \`${leakedCount}\` | \`${p95.toFixed(1)}ms\` |`,
    );
  }

  lines.push(``);
  lines.push(`## 5. Case-by-Case Execution Log`);
  lines.push(``);
  lines.push(
    `| Case ID | Scenario | Name | Status Match | Facts Verified | Leaked Assertions | Duration | Result |`,
  );
  lines.push(`|---|---|---|---|---|---|---|---|`);

  for (const c of caseResults) {
    const statusMatch = c.actualStatus === c.expectedStatus ? "✅" : `❌ (${c.actualStatus})`;
    const factsMatch = c.factsVerified ? "✅" : "❌";
    const leaked =
      c.forbiddenAssertionsLeaked.length === 0 ? "0" : `⚠️ ${c.forbiddenAssertionsLeaked.length}`;
    const resultTag = c.passed ? "PASS" : "FAIL";
    lines.push(
      `| \`${c.caseId}\` | \`${c.scenario}\` | ${c.caseName} | ${statusMatch} | ${factsMatch} | ${leaked} | \`${c.durationMs.toFixed(1)}ms\` | ${resultTag} |`,
    );
  }

  lines.push(``);
  lines.push(`---`);
  lines.push(`*Generated automatically by \`scripts/evaluate-pr4-quality-gates.ts\`.*`);

  return lines.join("\n");
}

async function main(): Promise<void> {
  try {
    const options = parseCliArgs(process.argv.slice(2));

    if (options.showHelp) {
      printHelp();
      process.exitCode = 0;
      return;
    }

    const customThresholds = loadCustomThresholds(options.customThresholdsPath);

    // Execute evaluation runner
    const report = await runBenchmarkEvaluation({
      mode: options.mode,
      scenario: options.scenario,
      thresholds: customThresholds,
    });

    // Output visual stdout table
    process.stdout.write(`${formatConsoleTable(report)}\n\n`);

    // Ensure output directories exist
    mkdirSync(dirname(options.jsonOutputPath), { recursive: true });
    mkdirSync(dirname(options.mdOutputPath), { recursive: true });

    // Write machine-readable JSON report
    writeFileSync(options.jsonOutputPath, `${JSON.stringify(report, null, 2)}\n`, "utf-8");
    process.stdout.write(`JSON report written to: ${options.jsonOutputPath}\n`);

    // Write human-readable Markdown report
    const mdContent = generateMarkdownReport(report);
    writeFileSync(options.mdOutputPath, `${mdContent}\n`, "utf-8");
    process.stdout.write(`Markdown report written to: ${options.mdOutputPath}\n\n`);

    // Assign exit code per gate outcome
    process.exitCode = report.exitCode;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`\n[PR4 EVALUATION ERROR]: ${msg}\n\n`);
    process.exitCode = 1;
  }
}

void main();
