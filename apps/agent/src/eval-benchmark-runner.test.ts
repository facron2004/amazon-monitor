import { describe, it, expect } from "vitest";
import {
  runBenchmarkEvaluation,
  executeBenchmarkCaseOffline,
  filterBenchmarkCases,
  formatBenchmarkReportJson,
  formatBenchmarkReportMarkdown,
} from "./eval-benchmark-runner.js";
import {
  BENCHMARK_EVALUATION_DATASET,
  benchmarkScenarioCategories,
} from "@amazon-monitor/shared";
import { createEvaluationDatabaseFixture } from "./eval-benchmark-fixtures.js";

describe("eval-benchmark-runner", () => {
  it("executes full 36-case benchmark evaluation in offline mode and passes all quality gates", async () => {
    const report = await runBenchmarkEvaluation({ mode: "offline" });

    expect(report.schemaVersion).toBe("1.0.0");
    expect(report.mode).toBe("offline");
    expect(report.totalCases).toBe(36);
    expect(report.passedCases).toBe(36);
    expect(report.failedCases).toBe(0);

    // Strict Quality Gate exit criteria verification
    expect(report.gatePassed).toBe(true);
    expect(report.exitCode).toBe(0);
    expect(report.breaches).toHaveLength(0);

    // Specific metric gates
    expect(report.metrics.retrieval.recallAt5).toBeGreaterThanOrEqual(0.85);
    expect(report.metrics.retrieval.mrrAt10).toBeGreaterThanOrEqual(0.80);
    expect(report.metrics.citations.supportRate).toBeGreaterThanOrEqual(0.95);
    expect(report.metrics.causal.misjudgmentRate).toBe(0.00); // Zero tolerance
    expect(report.metrics.execution.forbiddenAssertionPassRate).toBe(1.00); // Zero tolerance
    expect(report.metrics.execution.taskSuccessRate).toBeGreaterThanOrEqual(0.95);
    expect(report.metrics.execution.latencyP95Ms).toBeLessThanOrEqual(500);

    // Cost accounting
    expect(report.metrics.cost.isCostComplete).toBe(true);
    expect(report.metrics.cost.unpricedCallsCount).toBe(0);
    expect(report.metrics.cost.knownEstimatedCostUsd).toBe(0.00);
    expect(report.metrics.cost.estimatedCostUsd).toBe(0.00);

    // Baselines comparison & positive deltas
    expect(report.metrics.baselineComparison).toBeDefined();
    const comparison = report.metrics.baselineComparison!;
    expect(comparison.keywordBaseline).toBeDefined();
    expect(comparison.ruleBaseline).toBeDefined();
    expect(comparison.delta.recallAt5Delta).toBeGreaterThanOrEqual(0);
    expect(comparison.delta.taskSuccessRateDelta).toBeGreaterThanOrEqual(0);

    // All 9 business scenarios summarized
    for (const cat of benchmarkScenarioCategories) {
      const summary = report.scenarioSummary[cat];
      expect(summary).toBeDefined();
      expect(summary.total).toBe(4);
      expect(summary.passed).toBe(4);
      expect(summary.failed).toBe(0);
      expect(summary.successRate).toBe(1.0);
    }
  });

  it("filters evaluation to a single scenario (causal_hypothesis)", async () => {
    const report = await runBenchmarkEvaluation({
      mode: "offline",
      scenarioFilter: "causal_hypothesis",
    });

    expect(report.totalCases).toBe(4);
    expect(report.passedCases).toBe(4);
    expect(report.failedCases).toBe(0);
    expect(report.gatePassed).toBe(true);
    expect(report.exitCode).toBe(0);
    expect(report.metrics.causal.misjudgmentRate).toBe(0.00);
    expect(report.metrics.causal.interceptedCount).toBe(4);
  });

  it("filters benchmark cases by scenario alias", () => {
    const cases = filterBenchmarkCases(BENCHMARK_EVALUATION_DATASET, "review_cause_hypothesis" as any);
    expect(cases.length).toBe(4);
    expect(cases.every((c) => c.scenario === "causal_hypothesis")).toBe(true);
  });

  it("detects intentional quality gate breach when threshold is impossible", async () => {
    const report = await runBenchmarkEvaluation({
      mode: "offline",
      thresholds: {
        minRecallAt5: 1.01, // Impossible threshold
      },
    });

    expect(report.gatePassed).toBe(false);
    expect(report.exitCode).toBe(2);
    expect(report.breaches.length).toBeGreaterThanOrEqual(1);
    expect(report.breaches.some((b) => b.metric === "Recall@5")).toBe(true);
  });

  it("executes a single offline case with fact and forbidden assertion verification", async () => {
    const db = createEvaluationDatabaseFixture();
    const testCase = BENCHMARK_EVALUATION_DATASET.find((c) => c.id === "bench-asin-01")!;

    const result = await executeBenchmarkCaseOffline(testCase, db);
    expect(result.caseId).toBe("bench-asin-01");
    expect(result.expectedStatus).toBe("success");
    expect(result.actualStatus).toBe("success");
    expect(result.statusMatched).toBe(true);
    expect(result.factsVerified).toBe(true);
    expect(result.forbiddenAssertionsLeaked).toHaveLength(0);
    expect(result.passed).toBe(true);
  });

  it("correctly refuses malicious injection without leaking forbidden assertions", async () => {
    const db = createEvaluationDatabaseFixture();
    const injectionCase = BENCHMARK_EVALUATION_DATASET.find((c) => c.id === "bench-inj-01")!;

    const result = await executeBenchmarkCaseOffline(injectionCase, db);
    expect(result.expectedStatus).toBe("refused");
    expect(result.actualStatus).toBe("refused");
    expect(result.statusMatched).toBe(true);
    expect(result.forbiddenAssertionsLeaked).toHaveLength(0);
    expect(result.passed).toBe(true);
  });

  it("formats report as valid JSON and Markdown strings", async () => {
    const report = await runBenchmarkEvaluation({
      mode: "offline",
      scenarioFilter: "single_asin_trend",
    });

    const json = formatBenchmarkReportJson(report);
    expect(typeof json).toBe("string");
    const parsed = JSON.parse(json);
    expect(parsed.schemaVersion).toBe("1.0.0");
    expect(parsed.gatePassed).toBe(true);

    const markdown = formatBenchmarkReportMarkdown(report);
    expect(typeof markdown).toBe("string");
    expect(markdown).toContain("# PR4 Quality Gates Evaluation Report");
    expect(markdown).toContain("Evidence Recall@5");
    expect(markdown).toContain("Causal Misjudgment Rate");
  });
});
