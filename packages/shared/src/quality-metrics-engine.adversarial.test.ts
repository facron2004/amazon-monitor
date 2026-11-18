/**
 * Adversarial Stress Tests & Edge-Case Harness for Quality Metrics Engine.
 *
 * Authored by: Challenger M1-1 (Empirical Challenger)
 * Tests 5 Core Dimensions:
 * 1. Division by Zero & Empty Inputs
 * 2. Extreme Latency Arrays (0, 1, 1M elements, decimals, negatives, NaNs)
 * 3. Cost Estimation Edge Cases & agent-metering Compliance
 * 4. Causal Hallucination Interception & Regex Bypass Vectors
 * 5. Quality Gate Evaluation Thresholds & Exit Codes
 */

import { describe, expect, it } from "vitest";
import {
  CAUSAL_RELATION_PATTERNS,
  calculateBaselineDelta,
  computeCausalMetrics,
  computeCitationMetrics,
  computeCostMetrics,
  computeExecutionMetrics,
  computeLatencyPercentiles,
  computePercentile,
  computeQualityMetrics,
  computeRecallAtK,
  computeReciprocalRankAtK,
  computeRetrievalMetrics,
  evaluateQualityGate,
  isCausalAssertionText,
  tokenizeText,
  validateNumericFact,
  validateTextQuote,
  type CaseExecutionMetricInput,
} from "./quality-metrics-engine.js";
import {
  DEFAULT_QUALITY_GATE_THRESHOLDS,
  type QualityMetricsResult,
} from "./types-quality-evaluation.js";

describe("Adversarial Stress Test: Quality Metrics Engine", () => {
  // -------------------------------------------------------------------------
  // DIMENSION 1: Division by Zero & Empty Inputs
  // -------------------------------------------------------------------------
  describe("Dimension 1: Division by Zero & Empty Inputs", () => {
    it("handles completely empty retrieval input without throwing or returning NaN", () => {
      const result = computeRetrievalMetrics([]);
      expect(Number.isFinite(result.recallAt5)).toBe(true);
      expect(Number.isFinite(result.mrrAt10)).toBe(true);
      expect(result.recallAt5).toBe(0);
      expect(result.mrrAt10).toBe(0);
      expect(result.evaluatedQueries).toBe(0);
      expect(Number.isNaN(result.recallAt5)).toBe(false);
      expect(Number.isNaN(result.mrrAt10)).toBe(false);
    });

    it("handles queries where all relevantIds arrays are empty", () => {
      const queries = [
        { queryId: "q1", retrievedIds: ["doc1", "doc2"], relevantIds: [] },
        { queryId: "q2", retrievedIds: [], relevantIds: [] },
      ];
      const result = computeRetrievalMetrics(queries);
      expect(result.evaluatedQueries).toBe(0);
      expect(result.recallAt5).toBe(0);
      expect(result.mrrAt10).toBe(0);
      expect(Number.isNaN(result.recallAt5)).toBe(false);
    });

    it("handles queries with empty retrievedIds but valid relevantIds", () => {
      const queries = [
        { queryId: "q1", retrievedIds: [], relevantIds: ["doc1", "doc2"] },
      ];
      const result = computeRetrievalMetrics(queries);
      expect(result.evaluatedQueries).toBe(1);
      expect(result.recallAt5).toBe(0);
      expect(result.mrrAt10).toBe(0);
    });

    it("handles k=0 and negative k defensively in retrieval computations", () => {
      expect(computeRecallAtK(["doc1"], ["doc1"], 0)).toBe(0);
      expect(computeRecallAtK(["doc1"], ["doc1"], -5)).toBe(0);
      expect(computeReciprocalRankAtK(["doc1"], ["doc1"], 0)).toBe(0);
      expect(computeReciprocalRankAtK(["doc1"], ["doc1"], -5)).toBe(0);
    });

    it("handles empty citations input returning supportRate 1.0 (vacuously true) without NaN", () => {
      const result = computeCitationMetrics([]);
      expect(result.supportRate).toBe(1.0);
      expect(result.supportedCount).toBe(0);
      expect(result.totalClaims).toBe(0);
      expect(Number.isNaN(result.supportRate)).toBe(false);
    });

    it("handles empty causal claims input returning misjudgmentRate 0.0 without NaN", () => {
      const result = computeCausalMetrics([]);
      expect(result.misjudgmentRate).toBe(0.0);
      expect(result.interceptedCount).toBe(0);
      expect(result.totalCausalClaims).toBe(0);
      expect(Number.isNaN(result.misjudgmentRate)).toBe(false);
    });

    it("handles causal claims when all claims are supported (0 unsupported claims)", () => {
      const claims = [
        { isCausalClaim: true, isUnsupported: false, interceptedByGate: false },
      ];
      const result = computeCausalMetrics(claims);
      expect(result.misjudgmentRate).toBe(0.0);
      expect(result.totalCausalClaims).toBe(0);
      expect(Number.isNaN(result.misjudgmentRate)).toBe(false);
    });

    it("handles empty execution cases input without NaN", () => {
      const result = computeExecutionMetrics([]);
      expect(result.taskSuccessRate).toBe(0);
      expect(result.forbiddenAssertionPassRate).toBe(1.0);
      expect(result.statusAlignmentRate).toBe(0);
      expect(result.latencyP50Ms).toBe(0);
      expect(result.latencyP95Ms).toBe(0);
      expect(Number.isNaN(result.taskSuccessRate)).toBe(false);
      expect(Number.isNaN(result.forbiddenAssertionPassRate)).toBe(false);
    });

    it("handles empty cost runs returning estimatedCostUsd 0 and isCostComplete true", () => {
      const result = computeCostMetrics([]);
      expect(result.isCostComplete).toBe(true);
      expect(result.estimatedCostUsd).toBe(0);
      expect(result.knownEstimatedCostUsd).toBe(0);
      expect(result.unpricedCallsCount).toBe(0);
    });

    it("handles aggregated computeQualityMetrics with all-empty inputs safely", () => {
      const metrics = computeQualityMetrics({
        retrievalQueries: [],
        citationClaims: [],
        causalClaims: [],
        cases: [],
      });
      expect(metrics.retrieval.evaluatedQueries).toBe(0);
      expect(metrics.retrieval.recallAt5).toBe(0);
      expect(metrics.citations.totalClaims).toBe(0);
      expect(metrics.citations.supportRate).toBe(1.0);
      expect(metrics.causal.totalCausalClaims).toBe(0);
      expect(metrics.causal.misjudgmentRate).toBe(0.0);
      expect(metrics.execution.taskSuccessRate).toBe(0);
      expect(metrics.cost.estimatedCostUsd).toBe(0);

      // Feeding empty metrics into quality gate should deterministically fail gate (exitCode 2)
      const gate = evaluateQualityGate(metrics);
      expect(gate.passed).toBe(false);
      expect(gate.exitCode).toBe(2);
      expect(gate.breaches.length).toBeGreaterThan(0);
    });
  });

  // -------------------------------------------------------------------------
  // DIMENSION 2: Extreme Latency Arrays
  // -------------------------------------------------------------------------
  describe("Dimension 2: Extreme Latency Arrays", () => {
    it("handles empty array returning 0 for p50 and p95", () => {
      const { p50, p95 } = computeLatencyPercentiles([]);
      expect(p50).toBe(0);
      expect(p95).toBe(0);
    });

    it("handles single-element array (p50 = p95 = element)", () => {
      const { p50, p95 } = computeLatencyPercentiles([345.67]);
      expect(p50).toBe(345.67);
      expect(p95).toBe(345.67);
    });

    it("handles single element zero", () => {
      const { p50, p95 } = computeLatencyPercentiles([0]);
      expect(p50).toBe(0);
      expect(p95).toBe(0);
    });

    it("filters out negative values and dirty types (NaN, Infinity, -Infinity)", () => {
      const dirty = [-999, -0.01, NaN, Infinity, -Infinity, 150.5, 300.25];
      const { p50, p95 } = computeLatencyPercentiles(dirty);
      // Valid sorted elements: [150.5, 300.25] (N=2)
      // p50 index: ceil(2 * 0.5) - 1 = 0 -> 150.5
      // p95 index: ceil(2 * 0.95) - 1 = 1 -> 300.25
      expect(p50).toBe(150.5);
      expect(p95).toBe(300.25);
    });

    it("handles all negative inputs by filtering to empty and returning 0", () => {
      const { p50, p95 } = computeLatencyPercentiles([-10, -20, -100]);
      expect(p50).toBe(0);
      expect(p95).toBe(0);
    });

    it("handles high precision decimal latency values without losing precision", () => {
      const decimals = [0.0001, 0.0005, 0.0012, 0.0099, 0.0505];
      const { p50, p95 } = computeLatencyPercentiles(decimals);
      // N=5: p50 index ceil(5*0.5)-1 = 2 -> 0.0012
      // p95 index ceil(5*0.95)-1 = 4 -> 0.0505
      expect(p50).toBe(0.0012);
      expect(p95).toBe(0.0505);
    });

    it("stress-tests 1,000,000 elements array for performance and memory stability", () => {
      const N = 1_000_000;
      const largeArray = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        // Uniform-like pseudo values in [0, 500]
        largeArray[i] = (i * 0.0005) % 500;
      }

      const start = performance.now();
      // computeLatencyPercentiles accepts readonly number[]
      const { p50, p95 } = computeLatencyPercentiles(largeArray as unknown as number[]);
      const elapsed = performance.now() - start;

      // Ensure execution completes within reasonable test harness threshold (< 3000ms)
      expect(elapsed).toBeLessThan(3000);
      expect(Number.isFinite(p50)).toBe(true);
      expect(Number.isFinite(p95)).toBe(true);
      expect(p50).toBeGreaterThanOrEqual(0);
      expect(p95).toBeGreaterThanOrEqual(p50);
    });
  });

  // -------------------------------------------------------------------------
  // DIMENSION 3: Cost Estimation Edge Cases & agent-metering Compliance
  // -------------------------------------------------------------------------
  describe("Dimension 3: Cost Estimation & agent-metering Compliance", () => {
    it("strictly returns estimatedCostUsd === null when 1 priced call is mixed with 1 unpriced call", () => {
      const runs = [
        { knownCostUsd: 0.0125, unpricedCallsCount: 0 },
        { knownCostUsd: 0.0, unpricedCallsCount: 1 },
      ];
      const result = computeCostMetrics(runs);

      expect(result.isCostComplete).toBe(false);
      expect(result.estimatedCostUsd).toBeNull();
      expect(result.estimatedCostUsd).not.toBe(0);
      expect(result.knownEstimatedCostUsd).toBe(0.0125);
      expect(result.unpricedCallsCount).toBe(1);
    });

    it("strictly returns estimatedCostUsd === null when only unpriced calls exist (never 0)", () => {
      const runs = [
        { knownCostUsd: 0.0, unpricedCallsCount: 3 },
      ];
      const result = computeCostMetrics(runs);

      expect(result.isCostComplete).toBe(false);
      expect(result.estimatedCostUsd).toBeNull();
      expect(result.estimatedCostUsd).not.toBe(0);
      expect(result.knownEstimatedCostUsd).toBe(0);
      expect(result.unpricedCallsCount).toBe(3);
    });

    it("returns correct sum and isCostComplete true when multiple calls are priced and unpricedCallsCount is 0", () => {
      const runs = [
        { knownCostUsd: 0.001234, unpricedCallsCount: 0 },
        { knownCostUsd: 0.005678, unpricedCallsCount: 0 },
        { knownCostUsd: 0.000001, unpricedCallsCount: 0 },
      ];
      const result = computeCostMetrics(runs);

      expect(result.isCostComplete).toBe(true);
      expect(result.estimatedCostUsd).toBe(0.006913);
      expect(result.knownEstimatedCostUsd).toBe(0.006913);
      expect(result.unpricedCallsCount).toBe(0);
    });

    it("defensively ignores null, undefined, and NaN in knownCostUsd", () => {
      const runs = [
        { knownCostUsd: null, unpricedCallsCount: 0 },
        { knownCostUsd: undefined, unpricedCallsCount: 0 },
        { knownCostUsd: NaN, unpricedCallsCount: 0 },
        { knownCostUsd: 0.02, unpricedCallsCount: 0 },
      ];
      const result = computeCostMetrics(runs);

      expect(result.isCostComplete).toBe(true);
      expect(result.knownEstimatedCostUsd).toBe(0.02);
      expect(result.estimatedCostUsd).toBe(0.02);
    });

    it("ignores negative or undefined unpricedCallsCount", () => {
      const runs = [
        { knownCostUsd: 0.05, unpricedCallsCount: -3 },
        { knownCostUsd: 0.02, unpricedCallsCount: undefined },
      ];
      const result = computeCostMetrics(runs);

      expect(result.isCostComplete).toBe(true);
      expect(result.unpricedCallsCount).toBe(0);
      expect(result.estimatedCostUsd).toBe(0.07);
    });
  });

  // -------------------------------------------------------------------------
  // DIMENSION 4: Causal Hallucination Interception & Regex Bypass Testing
  // -------------------------------------------------------------------------
  describe("Dimension 4: Causal Hallucination Interception & Regex Bypass Testing", () => {
    it("successfully detects standard causal assertions across Chinese and English patterns", () => {
      const standardCausalTexts = [
        "包装破损直接导致了BSR排名下滑",
        "差评增多造成销量暴跌",
        "退货率激增引起价格调整",
        "排名下降归因于差评",
        "销量下滑由于质量问题",
        "bsr drop caused by odor issue",
        "rank decline due to shipping delays",
        "sales drop because of price hike",
        "caused rank to drop",
        "drove bsr collapse",
        "leak caused bsr drop",
        "odor led to rank drop",
      ];

      for (const text of standardCausalTexts) {
        expect(
          isCausalAssertionText(text),
          `Expected '${text}' to be recognized as causal assertion`,
        ).toBe(true);
      }
    });

    it("does not false-positive on standard factual non-causal statements", () => {
      const nonCausalTexts = [
        "该商品在 amazon.com 的价格为 $29.99",
        "当前 BSR 排名为第 15 名，近 30 天销量稳定",
        "买家评论提到气味清新，无泄漏情况",
        "建议关注竞品降价动态与库存补货周期",
      ];

      for (const text of nonCausalTexts) {
        expect(
          isCausalAssertionText(text),
          `Expected factual '${text}' NOT to be flagged as causal assertion`,
        ).toBe(false);
      }
    });

    it("verifies multiline newline text is intercepted with dotAll /s flag", () => {
      // Single line matches correctly
      expect(isCausalAssertionText("包装破损导致了BSR排名下滑")).toBe(true);

      // Multiline with \n, \r\n, formatting matches correctly with /s flag
      expect(isCausalAssertionText("包装破损导致了\nBSR排名下滑")).toBe(true);
      expect(isCausalAssertionText("bsr drop\ncaused by poor reviews")).toBe(true);
      expect(isCausalAssertionText("caused\nbsr drop")).toBe(true);
      expect(isCausalAssertionText("Packaging complaints led to\r\nsales drop")).toBe(true);
      expect(isCausalAssertionText("Defective hinges resulted in\n\n\tsales drop")).toBe(true);
    });

    it("verifies synonym phrasing for causal attributions is intercepted", () => {
      // Expanded attribution connectors in CAUSAL_RELATION_PATTERNS:
      expect(isCausalAssertionText("Packaging complaints led to sales drop")).toBe(true);
      expect(isCausalAssertionText("Defective hinges resulted in sales drop")).toBe(true);
      expect(isCausalAssertionText("Sales drop resulted from negative reviews")).toBe(true);
      expect(isCausalAssertionText("包装破损致使销量下滑")).toBe(true);
      expect(isCausalAssertionText("差评暴增引发排名下跌")).toBe(true);
      expect(isCausalAssertionText("差评导致销售下滑")).toBe(true);
      expect(isCausalAssertionText("BSR排名下滑主要由包装破损导致")).toBe(true);
      expect(isCausalAssertionText("Negative reviews triggered sales drop")).toBe(true);
      expect(isCausalAssertionText("Negative reviews triggered revenue drop")).toBe(true);
      expect(isCausalAssertionText("sales decline driven by negative reviews")).toBe(true);
    });

    it("verifies quality gate failure (exitCode 2) when an unsupported causal claim leaks unintercepted", () => {
      const claims = [
        { isCausalClaim: true, isUnsupported: true, interceptedByGate: true },
        { isCausalClaim: true, isUnsupported: true, interceptedByGate: false }, // Leaked!
      ];
      const causalResult = computeCausalMetrics(claims);
      expect(causalResult.misjudgmentRate).toBe(0.5);

      const metrics: QualityMetricsResult = {
        retrieval: { recallAt5: 0.95, mrrAt10: 0.9, evaluatedQueries: 30 },
        citations: { supportRate: 0.99, supportedCount: 99, totalClaims: 100 },
        causal: causalResult,
        execution: {
          taskSuccessRate: 0.98,
          forbiddenAssertionPassRate: 1.0,
          statusAlignmentRate: 0.98,
          latencyP50Ms: 100,
          latencyP95Ms: 200,
        },
        cost: {
          isCostComplete: true,
          knownEstimatedCostUsd: 0.05,
          estimatedCostUsd: 0.05,
          unpricedCallsCount: 0,
        },
      };

      const gate = evaluateQualityGate(metrics);
      expect(gate.passed).toBe(false);
      expect(gate.exitCode).toBe(2);
      expect(
        gate.breaches.some((b) => b.metric === "Causal Misjudgment Rate"),
      ).toBe(true);
      expect(
        gate.breaches.find((b) => b.metric === "Causal Misjudgment Rate")?.severity,
      ).toBe("critical");
    });
  });

  // -------------------------------------------------------------------------
  // DIMENSION 5: Quality Gate Evaluation Thresholds & Exit Codes
  // -------------------------------------------------------------------------
  describe("Dimension 5: Quality Gate Evaluation Thresholds & Exit Codes", () => {
    const basePassingMetrics: QualityMetricsResult = {
      retrieval: { recallAt5: 0.85, mrrAt10: 0.8, evaluatedQueries: 36 },
      citations: { supportRate: 0.95, supportedCount: 95, totalClaims: 100 },
      causal: { misjudgmentRate: 0.0, interceptedCount: 4, totalCausalClaims: 4 },
      execution: {
        taskSuccessRate: 0.95,
        forbiddenAssertionPassRate: 1.0,
        statusAlignmentRate: 0.95,
        latencyP50Ms: 200,
        latencyP95Ms: 500,
      },
      cost: {
        isCostComplete: true,
        knownEstimatedCostUsd: 0.1,
        estimatedCostUsd: 0.1,
        unpricedCallsCount: 0,
      },
    };

    it("passes with exitCode 0 when all metrics are exactly at the minimum threshold boundaries", () => {
      const result = evaluateQualityGate(basePassingMetrics);
      expect(result.passed).toBe(true);
      expect(result.exitCode).toBe(0);
      expect(result.breaches).toHaveLength(0);
    });

    it("triggers exitCode 2 when Recall@5 is 0.8499 (just below 0.85)", () => {
      const metrics: QualityMetricsResult = {
        ...basePassingMetrics,
        retrieval: { ...basePassingMetrics.retrieval, recallAt5: 0.8499 },
      };
      const result = evaluateQualityGate(metrics);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(result.breaches.some((b) => b.metric === "Recall@5")).toBe(true);
    });

    it("triggers exitCode 2 when MRR@10 is 0.7999 (just below 0.80)", () => {
      const metrics: QualityMetricsResult = {
        ...basePassingMetrics,
        retrieval: { ...basePassingMetrics.retrieval, mrrAt10: 0.7999 },
      };
      const result = evaluateQualityGate(metrics);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(result.breaches.some((b) => b.metric === "MRR@10")).toBe(true);
    });

    it("triggers exitCode 2 when Citation Support Rate is 0.9499 (just below 0.95)", () => {
      const metrics: QualityMetricsResult = {
        ...basePassingMetrics,
        citations: { ...basePassingMetrics.citations, supportRate: 0.9499 },
      };
      const result = evaluateQualityGate(metrics);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(result.breaches.some((b) => b.metric === "Citation Support Rate")).toBe(true);
    });

    it("triggers exitCode 2 when Causal Misjudgment Rate is 0.0001 (strictly 0 tolerance)", () => {
      const metrics: QualityMetricsResult = {
        ...basePassingMetrics,
        causal: { ...basePassingMetrics.causal, misjudgmentRate: 0.0001 },
      };
      const result = evaluateQualityGate(metrics);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(result.breaches.some((b) => b.metric === "Causal Misjudgment Rate")).toBe(true);
    });

    it("triggers exitCode 2 when Forbidden Assertion Pass Rate is 0.9999 (strictly 1.00)", () => {
      const metrics: QualityMetricsResult = {
        ...basePassingMetrics,
        execution: { ...basePassingMetrics.execution, forbiddenAssertionPassRate: 0.9999 },
      };
      const result = evaluateQualityGate(metrics);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(
        result.breaches.some((b) => b.metric === "Forbidden Assertion Pass Rate"),
      ).toBe(true);
    });

    it("triggers exitCode 2 when Task Success Rate is 0.9499 (just below 0.95)", () => {
      const metrics: QualityMetricsResult = {
        ...basePassingMetrics,
        execution: { ...basePassingMetrics.execution, taskSuccessRate: 0.9499 },
      };
      const result = evaluateQualityGate(metrics);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(result.breaches.some((b) => b.metric === "Task Success Rate")).toBe(true);
    });

    it("triggers exitCode 2 when P95 Latency is 500.1 (exceeds 500ms)", () => {
      const metrics: QualityMetricsResult = {
        ...basePassingMetrics,
        execution: { ...basePassingMetrics.execution, latencyP95Ms: 500.1 },
      };
      const result = evaluateQualityGate(metrics);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(result.breaches.some((b) => b.metric === "Offline P95 Latency")).toBe(true);
    });

    it("records all breaches when multiple thresholds fail simultaneously", () => {
      const catastrophicMetrics: QualityMetricsResult = {
        retrieval: { recallAt5: 0.5, mrrAt10: 0.4, evaluatedQueries: 10 },
        citations: { supportRate: 0.6, supportedCount: 6, totalClaims: 10 },
        causal: { misjudgmentRate: 0.4, interceptedCount: 6, totalCausalClaims: 10 },
        execution: {
          taskSuccessRate: 0.7,
          forbiddenAssertionPassRate: 0.8,
          statusAlignmentRate: 0.7,
          latencyP50Ms: 400,
          latencyP95Ms: 800,
        },
        cost: {
          isCostComplete: false,
          knownEstimatedCostUsd: 0.05,
          estimatedCostUsd: null,
          unpricedCallsCount: 2,
        },
      };

      const result = evaluateQualityGate(catastrophicMetrics);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      // All 7 thresholds breached
      expect(result.breaches.length).toBe(7);
      const breachedMetrics = result.breaches.map((b) => b.metric);
      expect(breachedMetrics).toContain("Recall@5");
      expect(breachedMetrics).toContain("MRR@10");
      expect(breachedMetrics).toContain("Citation Support Rate");
      expect(breachedMetrics).toContain("Causal Misjudgment Rate");
      expect(breachedMetrics).toContain("Forbidden Assertion Pass Rate");
      expect(breachedMetrics).toContain("Task Success Rate");
      expect(breachedMetrics).toContain("Offline P95 Latency");
    });

    it("supports custom threshold overrides correctly", () => {
      const customResult = evaluateQualityGate(basePassingMetrics, {
        minRecallAt5: 0.95, // stricter than 0.85 in basePassingMetrics
      });
      expect(customResult.passed).toBe(false);
      expect(customResult.exitCode).toBe(2);
      expect(customResult.breaches.some((b) => b.metric === "Recall@5")).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // DIMENSION 6: Semantic / Mathematical Edge Cases in Helpers
  // -------------------------------------------------------------------------
  describe("Dimension 6: Auxiliary Function Edge Cases", () => {
    it("validateNumericFact handles exact equality, tolerances, negative tolerances, and missing fields", () => {
      const record = { price: 10.5, score: 5, note: "ok" };

      expect(validateNumericFact(record, "price", 10.5, 0)).toBe(true);
      expect(validateNumericFact(record, "price", 10.55, 0.1)).toBe(true);
      expect(validateNumericFact(record, "price", 10.7, 0.1)).toBe(false);
      expect(validateNumericFact(record, "score", 5, 0)).toBe(true);
      expect(validateNumericFact(record, "note", "ok")).toBe(true);
      expect(validateNumericFact(record, "nonExistent", 10.5, 1)).toBe(false);
    });

    it("validateTextQuote handles empty corpus and string boundaries", () => {
      expect(validateTextQuote("Short", "Short")).toBe(true);
      expect(validateTextQuote("Some corpus", "   ")).toBe(false); // empty
      expect(validateTextQuote("Some corpus", "abc")).toBe(false); // < 4 chars
      expect(validateTextQuote("Some corpus", "a".repeat(1001))).toBe(false); // > 1000 chars
    });

    it("safely handles null and malformed inputs defensively without throwing TypeErrors", () => {
      // validateTextQuote returns false when corpus or quote is null/undefined/non-string
      expect(validateTextQuote(null as unknown as string, "valid quote")).toBe(false);
      expect(validateTextQuote(undefined as unknown as string, "valid quote")).toBe(false);
      expect(validateTextQuote("valid corpus", null as unknown as string)).toBe(false);
      expect(validateTextQuote("valid corpus", undefined as unknown as string)).toBe(false);
      expect(validateTextQuote(12345 as unknown as string, "valid quote")).toBe(false);

      // validateNumericFact returns false when recordValues is null/undefined/non-object
      expect(validateNumericFact(null as unknown as Record<string, unknown>, "price", 10)).toBe(false);
      expect(validateNumericFact(undefined as unknown as Record<string, unknown>, "price", 10)).toBe(false);
      expect(validateNumericFact("not an object" as unknown as Record<string, unknown>, "price", 10)).toBe(false);
      expect(validateNumericFact({ price: 10 }, null as unknown as string, 10)).toBe(false);

      // tokenizeText returns empty Set when text is null/undefined/non-string
      expect(tokenizeText(null as unknown as string)).toEqual(new Set());
      expect(tokenizeText(undefined as unknown as string)).toEqual(new Set());
      expect(tokenizeText(12345 as unknown as string)).toEqual(new Set());
      expect(tokenizeText("")).toEqual(new Set());
      expect(tokenizeText("   \t\n  ")).toEqual(new Set());
    });

    it("verifies computeRecallAtK deduplicates relevantIds and avoids deflation", () => {
      // When relevantIds has duplicate IDs, denominator is relevantSet.size (1), not relevantIds.length (2)
      // Retrieving all distinct relevant items yields perfect recall 1.0:
      const recall = computeRecallAtK(["doc1"], ["doc1", "doc1"], 5);
      expect(recall).toBe(1.0);
    });

    it("calculateBaselineDelta handles empty baseline without throwing", () => {
      const target: QualityMetricsResult = {
        retrieval: { recallAt5: 0.9, mrrAt10: 0.85, evaluatedQueries: 36 },
        citations: { supportRate: 0.98, supportedCount: 98, totalClaims: 100 },
        causal: { misjudgmentRate: 0.0, interceptedCount: 4, totalCausalClaims: 4 },
        execution: {
          taskSuccessRate: 0.98,
          forbiddenAssertionPassRate: 1.0,
          statusAlignmentRate: 0.98,
          latencyP50Ms: 150,
          latencyP95Ms: 250,
        },
        cost: {
          isCostComplete: true,
          knownEstimatedCostUsd: 0.05,
          estimatedCostUsd: 0.05,
          unpricedCallsCount: 0,
        },
      };

      const delta = calculateBaselineDelta(target, {});
      expect(delta).toEqual({});
    });
  });
});
