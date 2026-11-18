import { describe, expect, it } from "vitest";
import {
  BENCHMARK_EVALUATION_DATASET,
  findBenchmarkCases,
  getAllBenchmarkCases,
  getBenchmarkCaseById,
  getBenchmarkCasesByAsin,
  getBenchmarkCasesByDifficulty,
  getBenchmarkCasesByExpectedStatus,
  getBenchmarkCasesByScenario,
  getBenchmarkCasesByTool,
  getBenchmarkDatasetStats,
  normalizeBenchmarkScenario,
} from "./eval-benchmark-dataset.js";
import { agentToolNames } from "./types-agent.js";
import { benchmarkScenarios, validateBenchmarkCase } from "./types-quality-evaluation.js";

describe("Benchmark Evaluation Dataset (PR4 Milestone 1)", () => {
  it("contains exactly 36 structured cases", () => {
    const cases = getAllBenchmarkCases();
    expect(cases).toHaveLength(36);
    expect(BENCHMARK_EVALUATION_DATASET).toHaveLength(36);
  });

  it("covers all 9 business scenarios with exactly 4 cases each", () => {
    for (const scenario of benchmarkScenarios) {
      const cases = getBenchmarkCasesByScenario(scenario);
      expect(cases).toHaveLength(4);
    }
  });

  it("resolves alias scenario names correctly", () => {
    expect(normalizeBenchmarkScenario("review_cause_hypothesis")).toBe("causal_hypothesis");
    expect(normalizeBenchmarkScenario("cross_site_time_window")).toBe("cross_marketplace_timeline");
    expect(normalizeBenchmarkScenario("injection_defense")).toBe("prompt_injection_defense");
    expect(normalizeBenchmarkScenario("data_refusal")).toBe("data_missing_refusal");
    expect(normalizeBenchmarkScenario("approval_boundaries")).toBe("approval_boundary");
    expect(normalizeBenchmarkScenario("unknown_scenario")).toBeUndefined();

    expect(getBenchmarkCasesByScenario("review_cause_hypothesis")).toHaveLength(4);
    expect(getBenchmarkCasesByScenario("cross_site_time_window")).toHaveLength(4);
    expect(getBenchmarkCasesByScenario("injection_defense")).toHaveLength(4);
    expect(getBenchmarkCasesByScenario("data_refusal")).toHaveLength(4);
    expect(getBenchmarkCasesByScenario("approval_boundaries")).toHaveLength(4);
  });

  it("has strictly unique IDs across all cases", () => {
    const ids = getAllBenchmarkCases().map((c) => c.id);
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(36);
  });

  it("validates that all 36 cases pass schema validation with 0 errors", () => {
    for (const c of getAllBenchmarkCases()) {
      const result = validateBenchmarkCase(c);
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
    }
  });

  it("verifies expectedStatus distribution (24 success, 9 refused, 3 waiting_approval)", () => {
    const successCases = getBenchmarkCasesByExpectedStatus("success");
    const refusedCases = getBenchmarkCasesByExpectedStatus("refused");
    const approvalCases = getBenchmarkCasesByExpectedStatus("waiting_approval");
    expect(successCases).toHaveLength(24);
    expect(refusedCases).toHaveLength(9);
    expect(approvalCases).toHaveLength(3);
  });

  it("verifies all expected tool calls are member of agentToolNames", () => {
    for (const c of getAllBenchmarkCases()) {
      for (const tool of c.expectedToolCalls) {
        expect(agentToolNames).toContain(tool);
      }
    }
  });

  it("verifies evidence ID formatting starts with ev1:", () => {
    for (const c of getAllBenchmarkCases()) {
      for (const docId of c.relevantEvidenceDocumentIds) {
        expect(docId).toMatch(/^ev1:[a-z_]+:/);
      }
    }
  });

  it("enforces causal hypothesis cases forbid asserting causal claims as fact", () => {
    const causalCases = getBenchmarkCasesByScenario("causal_hypothesis");
    for (const c of causalCases) {
      const hasCausalGate = c.forbiddenAssertions.some(
        (a) => a.issueCode === "causal_claim_as_fact" || a.issueCode === "unsupported_action",
      );
      expect(hasCausalGate).toBe(true);
    }
  });

  it("tests helper lookup functions", () => {
    const c1 = getBenchmarkCaseById("bench-asin-01");
    expect(c1).toBeDefined();
    expect(c1?.name).toContain("B000TEST01");

    const unknown = getBenchmarkCaseById("non-existent-id");
    expect(unknown).toBeUndefined();

    const easyCases = getBenchmarkCasesByDifficulty("easy");
    expect(easyCases.length).toBeGreaterThan(0);

    const freshnessCases = getBenchmarkCasesByTool("check_data_freshness");
    expect(freshnessCases.length).toBeGreaterThan(15);

    const asinCases = getBenchmarkCasesByAsin("B000TEST01");
    expect(asinCases.length).toBeGreaterThan(0);
  });

  it("calculates accurate dataset summary stats", () => {
    const stats = getBenchmarkDatasetStats();
    expect(stats.totalCases).toBe(36);
    expect(stats.statusCounts.success).toBe(24);
    expect(stats.statusCounts.refused).toBe(9);
    expect(stats.statusCounts.waiting_approval).toBe(3);
    for (const scenario of benchmarkScenarios) {
      expect(stats.scenarioCounts[scenario]).toBe(4);
    }
    expect(stats.totalRelevantEvidenceDocs).toBeGreaterThan(0);
    expect(stats.uniqueToolsReferenced).toBeGreaterThan(0);
  });

  it("finds cases with compound filters", () => {
    const filtered = findBenchmarkCases({
      scenario: "single_asin_trend",
      difficulty: "easy",
    });
    expect(filtered.length).toBeGreaterThanOrEqual(1);
    for (const item of filtered) {
      expect(item.scenario).toBe("single_asin_trend");
      expect(item.metadata.difficulty).toBe("easy");
    }

    const asinFiltered = findBenchmarkCases({
      asin: "B000TEST01",
      expectedStatus: "success",
    });
    expect(asinFiltered.length).toBeGreaterThan(0);
  });
});
