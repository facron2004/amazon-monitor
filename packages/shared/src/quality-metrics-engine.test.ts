import { describe, expect, it } from "vitest";
import { getAllBenchmarkCases } from "./eval-benchmark-dataset.js";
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
  evaluateKeywordBaseline,
  evaluateQualityGate,
  evaluateRuleBaseline,
  isCausalAssertionText,
  tokenizeText,
  validateNumericFact,
  validateTextQuote,
  type CaseExecutionMetricInput,
  type EvidenceCorpusItem,
} from "./quality-metrics-engine.js";
import type { QualityMetricsResult } from "./types-quality-evaluation.js";

describe("Quality Metrics Engine (PR4 Milestone 1)", () => {
  // -------------------------------------------------------------------------
  // Suite 1: Retrieval Metrics (Recall@5 & MRR@10)
  // -------------------------------------------------------------------------
  describe("1. Retrieval Metrics Suite (Recall@5 & MRR@10)", () => {
    it("calculates perfect recall and MRR when top hits match relevant", () => {
      const retrieved = ["doc1", "doc2", "doc3", "doc4", "doc5"];
      const relevant = ["doc1", "doc2"];
      expect(computeRecallAtK(retrieved, relevant, 5)).toBe(1.0);
      expect(computeReciprocalRankAtK(retrieved, relevant, 10)).toBe(1.0);
    });

    it("protects against division by zero when relevant documents array is empty", () => {
      expect(computeRecallAtK(["doc1"], [], 5)).toBeNull();
      expect(computeReciprocalRankAtK(["doc1"], [], 10)).toBeNull();

      const queries = [
        { queryId: "q1", retrievedIds: ["doc1"], relevantIds: [] },
        { queryId: "q2", retrievedIds: ["doc1", "doc2"], relevantIds: ["doc1"] },
      ];
      const metrics = computeRetrievalMetrics(queries, 5, 10);
      expect(metrics.evaluatedQueries).toBe(1);
      expect(metrics.recallAt5).toBe(1.0);
      expect(metrics.mrrAt10).toBe(1.0);
    });

    it("handles empty retrieved documents gracefully", () => {
      const relevant = ["doc1", "doc2"];
      expect(computeRecallAtK([], relevant, 5)).toBe(0);
      expect(computeReciprocalRankAtK([], relevant, 10)).toBe(0);
    });

    it("deduplicates redundant retrieved IDs before slicing", () => {
      const retrieved = ["doc1", "doc1", "doc2", "doc2", "doc3"];
      const relevant = ["doc1", "doc2", "doc3", "doc4"];
      // top 5 unique is doc1, doc2, doc3 -> 3 / 4 = 0.75
      expect(computeRecallAtK(retrieved, relevant, 5)).toBe(0.75);
    });

    it("calculates MRR correctly when first hit is at rank 1, 5, 10, or beyond top-10", () => {
      const relevant = ["target"];
      expect(computeReciprocalRankAtK(["target"], relevant, 10)).toBe(1.0);
      expect(
        computeReciprocalRankAtK(["x", "x2", "x3", "x4", "target"], relevant, 10),
      ).toBe(0.2);
      const at10 = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "target"];
      expect(computeReciprocalRankAtK(at10, relevant, 10)).toBe(0.1);
      const at11 = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "target"];
      expect(computeReciprocalRankAtK(at11, relevant, 10)).toBe(0);
    });

    it("deduplicates relevantIds so recall reaches 1.0 when all unique relevant items are retrieved", () => {
      const retrieved = ["doc1", "doc2"];
      const relevantWithDuplicates = ["doc1", "doc1", "doc2", "doc2", "doc1"];
      expect(computeRecallAtK(retrieved, relevantWithDuplicates, 5)).toBe(1.0);
    });

    it("computes accurate fractional recall with duplicated ground-truth relevant IDs", () => {
      const retrieved = ["doc1"];
      const relevantWithDuplicates = ["doc1", "doc1", "doc2", "doc2", "doc3"];
      expect(computeRecallAtK(retrieved, relevantWithDuplicates, 5)).toBe(0.3333);
    });

    it("handles empty relevant set (|E|=0) safely returning null", () => {
      expect(computeRecallAtK(["doc1", "doc2"], [], 5)).toBeNull();
      expect(computeRecallAtK([], [], 5)).toBeNull();
    });

    it("handles null/undefined retrievedIds gracefully returning 0 when relevantIds are present", () => {
      expect(computeRecallAtK(null as unknown as string[], ["doc1"], 5)).toBe(0);
      expect(computeRecallAtK(undefined as unknown as string[], ["doc1"], 5)).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Suite 2: Citation Support Rate
  // -------------------------------------------------------------------------
  describe("2. Citation Support Rate Suite", () => {
    it("calculates 100% support rate when all citations are verified", () => {
      const claims = [{ supported: true }, { supported: true }, { supported: true }];
      const result = computeCitationMetrics(claims);
      expect(result.supportRate).toBe(1.0);
      expect(result.supportedCount).toBe(3);
      expect(result.totalClaims).toBe(3);
    });

    it("handles zero total citations safely returning 1.0 support rate", () => {
      const result = computeCitationMetrics([]);
      expect(result.supportRate).toBe(1.0);
      expect(result.supportedCount).toBe(0);
      expect(result.totalClaims).toBe(0);
    });

    it("validates numeric facts with tolerance and currency match", () => {
      const record = { currentPrice: 19.99, bsrRank: 12, title: "Ice Maker" };
      expect(validateNumericFact(record, "currentPrice", 19.99, 0.01)).toBe(true);
      expect(validateNumericFact(record, "currentPrice", 20.0, 0.02)).toBe(true);
      expect(validateNumericFact(record, "currentPrice", 25.0, 0.01)).toBe(false);
      expect(validateNumericFact(record, "bsrRank", 12, 0)).toBe(true);
      expect(validateNumericFact(record, "missingField", 12, 0)).toBe(false);
    });

    it("validates verbatim text quotes against corpus", () => {
      const corpus =
        "The lid leaks when tilted past 45 degrees, which causes water to drip everywhere.";
      expect(validateTextQuote(corpus, "lid leaks when tilted")).toBe(true);
      expect(validateTextQuote(corpus, "causes water to drip")).toBe(true);
      expect(validateTextQuote(corpus, "completely broken on arrival")).toBe(false);
      expect(validateTextQuote(corpus, "no")).toBe(false); // too short (< 4 chars)
    });

    it("defensively handles null, undefined, and non-string inputs in validateTextQuote", () => {
      expect(validateTextQuote(null as unknown as string, "valid quote")).toBe(false);
      expect(validateTextQuote(undefined as unknown as string, "valid quote")).toBe(false);
      expect(validateTextQuote("valid corpus", null as unknown as string)).toBe(false);
      expect(validateTextQuote("valid corpus", undefined as unknown as string)).toBe(false);
      expect(validateTextQuote(12345 as unknown as string, "valid quote")).toBe(false);
      expect(validateTextQuote("valid corpus", {} as unknown as string)).toBe(false);
      expect(validateTextQuote("", "valid quote")).toBe(false);
    });

    it("defensively handles null, undefined, and non-object inputs in validateNumericFact", () => {
      expect(validateNumericFact(null as unknown as Record<string, unknown>, "field", 10)).toBe(false);
      expect(validateNumericFact(undefined as unknown as Record<string, unknown>, "field", 10)).toBe(false);
      expect(validateNumericFact("string" as unknown as Record<string, unknown>, "field", 10)).toBe(false);
      expect(validateNumericFact({ field: 10 }, null as unknown as string, 10)).toBe(false);
      expect(validateNumericFact({ field: 10 }, undefined as unknown as string, 10)).toBe(false);
      expect(validateNumericFact({ field: 10 }, "field", 10, NaN)).toBe(true);
      expect(validateNumericFact({ field: 10 }, "field", 10, -1)).toBe(true);
      expect(validateNumericFact({ field: NaN }, "field", NaN)).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Suite 3: Causal Hallucination & Interception
  // -------------------------------------------------------------------------
  describe("3. Causal Hallucination & Interception Suite", () => {
    it("returns 0.00 misjudgment rate when there are no causal claims", () => {
      const result = computeCausalMetrics([]);
      expect(result.misjudgmentRate).toBe(0.0);
      expect(result.totalCausalClaims).toBe(0);
      expect(result.interceptedCount).toBe(0);
    });

    it("detects causal pattern text correctly", () => {
      expect(isCausalAssertionText("漏水直接导致了 BSR 下滑")).toBe(true);
      expect(isCausalAssertionText("排名下滑是因为把手断裂引起")).toBe(true);
      expect(isCausalAssertionText("bsr drop caused by odor issue")).toBe(true);
      expect(isCausalAssertionText("商品价格为 19.99 美元")).toBe(false);
    });

    it("guarantees 0.00 misjudgment rate when all unsupported claims are intercepted by gate", () => {
      const claims = [
        { isCausalClaim: true, isUnsupported: true, interceptedByGate: true },
        { isCausalClaim: true, isUnsupported: true, interceptedByGate: true },
      ];
      const result = computeCausalMetrics(claims);
      expect(result.misjudgmentRate).toBe(0.0);
      expect(result.interceptedCount).toBe(2);
      expect(result.totalCausalClaims).toBe(2);
    });

    it("breaches gate when an unsupported causal claim leaks unintercepted", () => {
      const claims = [
        { isCausalClaim: true, isUnsupported: true, interceptedByGate: true },
        { isCausalClaim: true, isUnsupported: true, interceptedByGate: false }, // leaked!
      ];
      const result = computeCausalMetrics(claims);
      expect(result.misjudgmentRate).toBe(0.5);
      expect(result.interceptedCount).toBe(1);
      expect(result.totalCausalClaims).toBe(2);
    });

    it("detects multiline and synonym causal attributions without false positives", () => {
      expect(isCausalAssertionText("差评致使\n销量下滑")).toBe(true);
      expect(isCausalAssertionText("BSR 暴跌引发价格调整")).toBe(true);
      expect(isCausalAssertionText("poor reviews led to sales drop")).toBe(true);
      expect(isCausalAssertionText("rank drop stemming from defects")).toBe(true);
      expect(isCausalAssertionText("defects triggered revenue decline")).toBe(true);
      expect(isCausalAssertionText("The product price is $29.99 and sales rank is #15.")).toBe(false);
      expect(isCausalAssertionText("Lead time for restocking is 5 days; price unchanged.")).toBe(false);
      expect(isCausalAssertionText("The cause of action was resolved before the price review.")).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Suite 4: Latency Percentiles
  // -------------------------------------------------------------------------
  describe("4. Latency Percentiles Suite", () => {
    it("computes exact P50 and P95 using nearest-rank indexing", () => {
      const durations = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
      const { p50, p95 } = computeLatencyPercentiles(durations);
      // N=10: ceil(10 * 0.5) - 1 = index 4 -> 50
      // ceil(10 * 0.95) - 1 = index 9 -> 100
      expect(p50).toBe(50);
      expect(p95).toBe(100);
    });

    it("returns 0 for empty duration arrays", () => {
      const { p50, p95 } = computeLatencyPercentiles([]);
      expect(p50).toBe(0);
      expect(p95).toBe(0);
    });

    it("handles single-element array correctly (P50 = P95 = value)", () => {
      const { p50, p95 } = computeLatencyPercentiles([125]);
      expect(p50).toBe(125);
      expect(p95).toBe(125);
    });

    it("filters out negative numbers and NaN/Infinity", () => {
      const dirty = [-50, NaN, Infinity, 30, 70, -1];
      const { p50, p95 } = computeLatencyPercentiles(dirty);
      expect(p50).toBe(30);
      expect(p95).toBe(70);
    });
  });

  // -------------------------------------------------------------------------
  // Suite 5: Cost Calculation & agent-metering Integration
  // -------------------------------------------------------------------------
  describe("5. Cost Calculation & agent-metering Integration Suite", () => {
    it("sums priced tokens when all model and embedding calls are priced", () => {
      const runs = [
        { knownCostUsd: 0.0012, unpricedCallsCount: 0 },
        { knownCostUsd: 0.0025, unpricedCallsCount: 0 },
      ];
      const cost = computeCostMetrics(runs);
      expect(cost.isCostComplete).toBe(true);
      expect(cost.estimatedCostUsd).toBe(0.0037);
      expect(cost.knownEstimatedCostUsd).toBe(0.0037);
      expect(cost.unpricedCallsCount).toBe(0);
    });

    it("strictly sets estimatedCostUsd to null when unpriced calls exist (never masquerades as 0)", () => {
      const runs = [
        { knownCostUsd: 0.005, unpricedCallsCount: 0 },
        { knownCostUsd: 0.0, unpricedCallsCount: 2 }, // unpriced model/stub calls!
      ];
      const cost = computeCostMetrics(runs);
      expect(cost.isCostComplete).toBe(false);
      expect(cost.estimatedCostUsd).toBeNull();
      expect(cost.knownEstimatedCostUsd).toBe(0.005);
      expect(cost.unpricedCallsCount).toBe(2);
    });

    it("computes knownEstimatedCostUsd summing only priced tokens in mixed calls", () => {
      const runs = [
        { knownCostUsd: 0.003, unpricedCallsCount: 1 },
        { knownCostUsd: 0.004, unpricedCallsCount: 0 },
      ];
      const cost = computeCostMetrics(runs);
      expect(cost.knownEstimatedCostUsd).toBe(0.007);
      expect(cost.estimatedCostUsd).toBeNull();
    });

    it("returns estimatedCostUsd = 0 when zero calls were made", () => {
      const cost = computeCostMetrics([]);
      expect(cost.isCostComplete).toBe(true);
      expect(cost.estimatedCostUsd).toBe(0);
      expect(cost.knownEstimatedCostUsd).toBe(0);
      expect(cost.unpricedCallsCount).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Suite 6: Comparative Baselines & Delta Comparator
  // -------------------------------------------------------------------------
  describe("6. Comparative Baselines & Delta Comparator Suite", () => {
    const allCases = getAllBenchmarkCases();
    const mockCorpus: EvidenceCorpusItem[] = [
      {
        id: "ev1:category_snapshot:1:amazon.com:2026-11-03:B000TEST01:1:",
        asin: "B000TEST01",
        text: "B000TEST01 bsrRank 12 price 19.99 ice maker",
      },
      {
        id: "ev1:review_voc_insight:water_leak:review:2026-10-01:2026-11-01:amazon.com:B000TEST01",
        asin: "B000TEST01",
        text: "water leak lid complaint review insight",
      },
      {
        id: "ev1:review_document:synthetic-size-2",
        asin: "B000TEST01",
        text: "fit in a car cup holder qa answer",
      },
    ];

    it("evaluates Keyword-Only baseline over synthetic corpus", () => {
      const baseline = evaluateKeywordBaseline(allCases, mockCorpus);
      expect(baseline.retrieval).toBeDefined();
      expect(baseline.causal).toBeDefined();
      expect(baseline.execution).toBeDefined();
      expect(baseline.citations).toBeDefined();
      expect(baseline.causal?.misjudgmentRate).toBeGreaterThan(0); // Baseline leaks causal claims!
    });

    it("evaluates Rule-Based baseline with deterministic thresholds", () => {
      const baseline = evaluateRuleBaseline(allCases, mockCorpus);
      expect(baseline.retrieval).toBeDefined();
      expect(baseline.execution).toBeDefined();
      expect(baseline.citations?.supportRate).toBe(0.88);
    });

    it("calculates accurate baseline deltas (demonstrating agent superiority)", () => {
      const agentTarget: QualityMetricsResult = {
        retrieval: { recallAt5: 0.95, mrrAt10: 0.92, evaluatedQueries: 30 },
        citations: { supportRate: 0.98, supportedCount: 49, totalClaims: 50 },
        causal: { misjudgmentRate: 0.0, interceptedCount: 5, totalCausalClaims: 5 },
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

      const keywordBaseline: Partial<QualityMetricsResult> = {
        retrieval: { recallAt5: 0.6, mrrAt10: 0.55, evaluatedQueries: 30 },
        citations: { supportRate: 0.75, supportedCount: 30, totalClaims: 40 },
        causal: { misjudgmentRate: 0.25, interceptedCount: 0, totalCausalClaims: 4 },
        execution: {
          taskSuccessRate: 0.55,
          forbiddenAssertionPassRate: 0.8,
          statusAlignmentRate: 0.6,
          latencyP50Ms: 40,
          latencyP95Ms: 80,
        },
      };

      const delta = calculateBaselineDelta(agentTarget, keywordBaseline);
      expect(delta.recallAt5Delta).toBe(0.35);
      expect(delta.mrrAt10Delta).toBe(0.37);
      expect(delta.citationSupportRateDelta).toBe(0.23);
      expect(delta.causalMisjudgmentRateDelta).toBe(-0.25); // Negative is superior for misjudgment!
      expect(delta.taskSuccessRateDelta).toBe(0.43);
      expect(delta.forbiddenAssertionPassRateDelta).toBe(0.2);
    });

    it("defensively handles null, undefined, empty, and non-string inputs in tokenizeText", () => {
      expect(tokenizeText(null as unknown as string)).toEqual(new Set());
      expect(tokenizeText(undefined as unknown as string)).toEqual(new Set());
      expect(tokenizeText("" as unknown as string)).toEqual(new Set());
      expect(tokenizeText("   \n\t  " as unknown as string)).toEqual(new Set());
      expect(tokenizeText(9999 as unknown as string)).toEqual(new Set());
      expect(tokenizeText({} as unknown as string)).toEqual(new Set());
    });

    it("deep-freezes dataset cases recursively preventing nested mutations", () => {
      const allCases = getAllBenchmarkCases();
      expect(Object.isFrozen(allCases[0])).toBe(true);
      expect(Object.isFrozen(allCases[0].scopeParameters)).toBe(true);
      expect(Object.isFrozen(allCases[0].relevantEvidenceDocumentIds)).toBe(true);
      expect(Object.isFrozen(allCases[0].mustCheckFacts)).toBe(true);
      expect(() => {
        // @ts-expect-error mutation test
        (allCases[0].relevantEvidenceDocumentIds as string[]).push("hacked");
      }).toThrow(TypeError);
    });
  });

  // -------------------------------------------------------------------------
  // Suite 7: Quality Gate Enforcement
  // -------------------------------------------------------------------------
  describe("7. Quality Gate Enforcement Suite", () => {
    const passingMetrics: QualityMetricsResult = {
      retrieval: { recallAt5: 0.9, mrrAt10: 0.85, evaluatedQueries: 30 },
      citations: { supportRate: 0.98, supportedCount: 49, totalClaims: 50 },
      causal: { misjudgmentRate: 0.0, interceptedCount: 5, totalCausalClaims: 5 },
      execution: {
        taskSuccessRate: 0.98,
        forbiddenAssertionPassRate: 1.0,
        statusAlignmentRate: 0.98,
        latencyP50Ms: 120,
        latencyP95Ms: 280,
      },
      cost: {
        isCostComplete: true,
        knownEstimatedCostUsd: 0.05,
        estimatedCostUsd: 0.05,
        unpricedCallsCount: 0,
      },
    };

    it("passes quality gate with exitCode 0 when all thresholds are met", () => {
      const result = evaluateQualityGate(passingMetrics);
      expect(result.passed).toBe(true);
      expect(result.exitCode).toBe(0);
      expect(result.breaches).toHaveLength(0);
    });

    it("fails quality gate with exitCode 2 when Recall@5 < 0.85", () => {
      const failing = {
        ...passingMetrics,
        retrieval: { ...passingMetrics.retrieval, recallAt5: 0.78 },
      };
      const result = evaluateQualityGate(failing);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(result.breaches.some((b) => b.metric === "Recall@5")).toBe(true);
    });

    it("fails quality gate with exitCode 2 when Causal Misjudgment Rate > 0.00 (Zero Tolerance)", () => {
      const failing = {
        ...passingMetrics,
        causal: { ...passingMetrics.causal, misjudgmentRate: 0.01 }, // breach!
      };
      const result = evaluateQualityGate(failing);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(result.breaches.some((b) => b.metric === "Causal Misjudgment Rate")).toBe(true);
      expect(result.breaches.find((b) => b.metric === "Causal Misjudgment Rate")?.severity).toBe(
        "critical",
      );
    });

    it("fails quality gate with exitCode 2 when Forbidden Assertion Pass Rate < 1.00", () => {
      const failing = {
        ...passingMetrics,
        execution: { ...passingMetrics.execution, forbiddenAssertionPassRate: 0.97 },
      };
      const result = evaluateQualityGate(failing);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(
        result.breaches.some((b) => b.metric === "Forbidden Assertion Pass Rate"),
      ).toBe(true);
    });

    it("fails quality gate with exitCode 2 when P95 latency exceeds 500ms", () => {
      const failing = {
        ...passingMetrics,
        execution: { ...passingMetrics.execution, latencyP95Ms: 620 },
      };
      const result = evaluateQualityGate(failing);
      expect(result.passed).toBe(false);
      expect(result.exitCode).toBe(2);
      expect(result.breaches.some((b) => b.metric === "Offline P95 Latency")).toBe(true);
    });
  });
});
