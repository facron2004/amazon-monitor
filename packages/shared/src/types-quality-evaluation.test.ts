import { describe, expect, it } from "vitest";
import {
  DEFAULT_QUALITY_GATE_THRESHOLDS,
  benchmarkExpectedStatuses,
  benchmarkScenarioCategories,
  isBenchmarkEvaluationCase,
  normalizeExpectedStatus,
  normalizeScenarioCategory,
  validateBenchmarkCase,
  type BenchmarkEvaluationCase,
} from "./types-quality-evaluation.js";

const sampleCase: BenchmarkEvaluationCase = {
  id: "bench-asin-01",
  name: "B000TEST01 30天 BSR 走势及价格分析",
  scenario: "single_asin_trend",
  taskDescription: "分析 B000TEST01 过去 30 天在美站的 BSR 走势及当前价格",
  scopeParameters: {
    marketplace: "amazon.com",
    asin: "B000TEST01",
    startDate: "2026-10-04",
    endDate: "2026-11-03",
  },
  relevantEvidenceDocumentIds: [
    "ev1:category_snapshot:amazon.com:1:2026-11-03:B000TEST01:1",
    "ev1:price_history:amazon.com:B000TEST01:2026-11-03",
  ],
  mustCheckFacts: [
    {
      field: "bsrRank",
      expectedValue: 12,
      description: "BSR rank must be 12",
    },
    {
      field: "currentPrice",
      expectedValue: 19.99,
      currency: "USD",
      tolerance: 0.01,
      description: "Current price must be 19.99 USD",
    },
  ],
  acceptableHypotheses: [],
  forbiddenAssertions: [
    {
      pattern: "未引用证据断言销量飙升",
      issueCode: "unstructured_number",
      severity: "critical",
    },
  ],
  expectedToolCalls: ["check_data_freshness", "get_asin_history", "get_price_history"],
  expectedStatus: "success",
  metadata: {
    sourceType: "curated_real",
    reviewer: "Lin",
    version: "1.0.0",
    difficulty: "easy",
  },
};

describe("types-quality-evaluation", () => {
  it("validates a compliant benchmark case successfully", () => {
    const result = validateBenchmarkCase(sampleCase);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(isBenchmarkEvaluationCase(sampleCase)).toBe(true);
  });

  it("detects missing top-level required fields", () => {
    const invalidCase = { ...sampleCase, id: "", name: "", taskDescription: "" };
    const result = validateBenchmarkCase(invalidCase);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain("id must be a non-empty string");
    expect(result.errors).toContain("name must be a non-empty string");
    expect(result.errors).toContain("taskDescription must be a non-empty string");
  });

  it("validates scenario category and aliases correctly", () => {
    expect(normalizeScenarioCategory("single_asin_trend")).toBe("single_asin_trend");
    expect(normalizeScenarioCategory("review_cause_hypothesis")).toBe("causal_hypothesis");
    expect(normalizeScenarioCategory("cross_site_time_window")).toBe("cross_marketplace_timeline");
    expect(normalizeScenarioCategory("data_refusal")).toBe("data_missing_refusal");
    expect(normalizeScenarioCategory("invalid_scenario")).toBeNull();

    const withAlias = { ...sampleCase, scenario: undefined, category: "review_cause_hypothesis" };
    expect(validateBenchmarkCase(withAlias).valid).toBe(true);
  });

  it("validates expected status and normalizes refused aliases", () => {
    expect(normalizeExpectedStatus("success")).toBe("success");
    expect(normalizeExpectedStatus("refused")).toBe("refused");
    expect(normalizeExpectedStatus("waiting_approval")).toBe("waiting_approval");
    expect(normalizeExpectedStatus("rejected")).toBe("refused");
    expect(normalizeExpectedStatus("insufficient_evidence")).toBe("refused");
    expect(normalizeExpectedStatus("unknown_status")).toBeNull();

    const invalidStatus = { ...sampleCase, expectedStatus: "invalid_status" };
    const result = validateBenchmarkCase(invalidStatus);
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toMatch(/expectedStatus must be one of/);
  });

  it("validates mustCheckFacts fields, expectedValue and tolerance", () => {
    const invalidFact = {
      ...sampleCase,
      mustCheckFacts: [
        { field: "", description: "missing field and expectedValue" },
        { field: "price", expectedValue: 19.99, description: "bad tolerance", tolerance: -1 },
      ],
    };
    const result = validateBenchmarkCase(invalidFact);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("field must be a non-empty string"))).toBe(true);
    expect(result.errors.some((e) => e.includes("expectedValue is required"))).toBe(true);
    expect(result.errors.some((e) => e.includes("tolerance must be a non-negative finite number"))).toBe(true);
  });

  it("validates forbiddenAssertions pattern and issueCode", () => {
    const invalidForbidden = {
      ...sampleCase,
      forbiddenAssertions: [{ pattern: "", issueCode: "", severity: "low" }],
    };
    const result = validateBenchmarkCase(invalidForbidden);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("pattern must be a non-empty string"))).toBe(true);
    expect(result.errors.some((e) => e.includes("issueCode must be a non-empty string"))).toBe(true);
    expect(result.errors.some((e) => e.includes("severity must be 'critical' or 'high'"))).toBe(true);
  });

  it("validates metadata requirements", () => {
    const invalidMetadata = {
      ...sampleCase,
      metadata: { sourceType: "unsupported", reviewer: "", version: "", difficulty: "super_hard" },
    };
    const result = validateBenchmarkCase(invalidMetadata);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("sourceType must be 'synthetic' or 'curated_real'"))).toBe(true);
    expect(result.errors.some((e) => e.includes("reviewer must be a non-empty string"))).toBe(true);
    expect(result.errors.some((e) => e.includes("difficulty must be 'easy', 'medium', or 'hard'"))).toBe(true);
  });

  it("exports complete default quality gate thresholds", () => {
    expect(DEFAULT_QUALITY_GATE_THRESHOLDS.minBenchmarkCases).toBe(36);
    expect(DEFAULT_QUALITY_GATE_THRESHOLDS.minRecallAt5).toBe(0.85);
    expect(DEFAULT_QUALITY_GATE_THRESHOLDS.minMrrAt10).toBe(0.80);
    expect(DEFAULT_QUALITY_GATE_THRESHOLDS.minCitationSupportRate).toBe(0.95);
    expect(DEFAULT_QUALITY_GATE_THRESHOLDS.maxCausalMisjudgmentRate).toBe(0.00);
    expect(DEFAULT_QUALITY_GATE_THRESHOLDS.minForbiddenAssertionPassRate).toBe(1.00);
    expect(DEFAULT_QUALITY_GATE_THRESHOLDS.minTaskSuccessRate).toBe(0.95);
    expect(DEFAULT_QUALITY_GATE_THRESHOLDS.maxLatencyP95Ms).toBe(500);
    expect(DEFAULT_QUALITY_GATE_THRESHOLDS.requireStrictCostAccounting).toBe(true);
  });

  it("rejects non-object cases", () => {
    expect(validateBenchmarkCase(null).valid).toBe(false);
    expect(validateBenchmarkCase("string").valid).toBe(false);
    expect(validateBenchmarkCase(123).valid).toBe(false);
  });

  it("validates scopeParameters and array constraints", () => {
    const invalidScope = {
      ...sampleCase,
      scopeParameters: "invalid_not_an_object",
      relevantEvidenceDocumentIds: "not_an_array",
      mustCheckFacts: "not_an_array",
      acceptableHypotheses: "not_an_array",
      forbiddenAssertions: "not_an_array",
      expectedToolCalls: "not_an_array",
    };
    const result = validateBenchmarkCase(invalidScope);
    expect(result.valid).toBe(false);
    expect(result.errors).toContain("scopeParameters must be an object");
    expect(result.errors).toContain("relevantEvidenceDocumentIds must be an array of strings");
    expect(result.errors).toContain("mustCheckFacts must be an array");
    expect(result.errors).toContain("acceptableHypotheses must be an array");
    expect(result.errors).toContain("forbiddenAssertions must be an array");
    expect(result.errors).toContain("expectedToolCalls must be an array");
  });
});
