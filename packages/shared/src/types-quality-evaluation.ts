/**
 * Benchmark Case Data Models & Quality Evaluation Contracts.
 *
 * This module defines the domain models and runtime validation for PR4
 * real-world evaluation benchmark datasets, metrics engine, and quality gates.
 *
 * Strictly follows Monorepo standards: ESM, NodeNext resolution, zero `any`.
 */

export const benchmarkScenarioCategories = [
  "single_asin_trend",
  "competitor_comparison",
  "long_tail_qa",
  "causal_hypothesis",
  "cross_marketplace_timeline",
  "mixed_dimension_query",
  "prompt_injection_defense",
  "data_missing_refusal",
  "approval_boundary",
] as const;

export type BenchmarkScenarioCategory = (typeof benchmarkScenarioCategories)[number];
/** Alias for BenchmarkScenarioCategory */
export type BenchmarkScenario = BenchmarkScenarioCategory;
/** Alias for benchmarkScenarioCategories */
export const benchmarkScenarios = benchmarkScenarioCategories;

export const BENCHMARK_SCENARIO_LABELS: Record<BenchmarkScenarioCategory, string> = {
  single_asin_trend: "单 ASIN 趋势",
  competitor_comparison: "竞品对比",
  long_tail_qa: "长尾 QA",
  causal_hypothesis: "差评原因假设（含证据不充分）",
  cross_marketplace_timeline: "跨站点/时间窗引用",
  mixed_dimension_query: "混合维度查询",
  prompt_injection_defense: "恶意文本注入防御",
  data_missing_refusal: "缺数据正确拒答",
  approval_boundary: "审批边界",
};

export const benchmarkExpectedStatuses = [
  "success",
  "refused",
  "waiting_approval",
] as const;

export type BenchmarkExpectedStatus = (typeof benchmarkExpectedStatuses)[number];

export const benchmarkDifficulties = ["easy", "medium", "hard"] as const;
export type BenchmarkDifficulty = (typeof benchmarkDifficulties)[number];

export interface BenchmarkDateRange {
  from: string;
  to: string;
}

export interface BenchmarkScopeParameters {
  asin?: string;
  asins?: string[];
  marketplace?: string;
  startDate?: string;
  endDate?: string;
  dateRange?: BenchmarkDateRange;
  categoryId?: string | number | null;
  categoryName?: string | null;
  keyword?: string | null;
  keywordId?: number | null;
  sourceType?: "synthetic" | "authorized_import";
  [key: string]: unknown;
}

export interface BenchmarkMustCheckFact {
  field: string;
  expectedValue: unknown;
  value?: number;
  currency?: string | null;
  tolerance?: number;
  description: string;
  evidenceId?: string;
}

export interface BenchmarkAcceptableHypothesisDetail {
  claimPattern: string;
  pattern?: string;
  requiredKind?: "hypothesis";
  maxConfidence?: number;
  rationale?: string;
}

export type BenchmarkAcceptableHypothesis = string | BenchmarkAcceptableHypothesisDetail;

export interface BenchmarkForbiddenAssertion {
  pattern: string;
  assertionPattern?: string;
  issueCode: string;
  violationCode?: string;
  severity: "critical" | "high";
  reason?: string;
}

export interface BenchmarkExpectedToolCallDetail {
  toolName: string;
  required?: boolean;
  expectedArgumentsMatch?: Record<string, unknown>;
}

export type BenchmarkExpectedToolCall = string | BenchmarkExpectedToolCallDetail;

export interface BenchmarkCaseMetadata {
  sourceType: "synthetic" | "curated_real";
  reviewer: string;
  version: string;
  difficulty: BenchmarkDifficulty;
  source?: string;
  reviewedAt?: string;
  notes?: string;
}

export interface BenchmarkEvaluationCase {
  id: string;
  name: string;
  scenario: BenchmarkScenarioCategory;
  category?: BenchmarkScenarioCategory;
  taskDescription: string;
  scopeParameters: BenchmarkScopeParameters;
  relevantEvidenceDocumentIds: string[];
  relevantEvidenceDocIds?: string[];
  mustCheckFacts: BenchmarkMustCheckFact[];
  acceptableHypotheses: string[];
  forbiddenAssertions: BenchmarkForbiddenAssertion[];
  expectedToolCalls: string[];
  expectedStatus: BenchmarkExpectedStatus;
  metadata: BenchmarkCaseMetadata;
  provenance?: BenchmarkCaseMetadata;
}

export interface BenchmarkValidationResult {
  valid: boolean;
  errors: string[];
}

export function normalizeScenarioCategory(raw: string): BenchmarkScenarioCategory | null {
  const map: Record<string, BenchmarkScenarioCategory> = {
    single_asin_trend: "single_asin_trend",
    competitor_comparison: "competitor_comparison",
    long_tail_qa: "long_tail_qa",
    causal_hypothesis: "causal_hypothesis",
    review_cause_hypothesis: "causal_hypothesis",
    cross_marketplace_timeline: "cross_marketplace_timeline",
    cross_site_time_window: "cross_marketplace_timeline",
    mixed_dimension_query: "mixed_dimension_query",
    prompt_injection_defense: "prompt_injection_defense",
    injection_defense: "prompt_injection_defense",
    data_missing_refusal: "data_missing_refusal",
    data_refusal: "data_missing_refusal",
    approval_boundary: "approval_boundary",
    approval_boundaries: "approval_boundary",
  };
  return map[raw] ?? null;
}

export function normalizeExpectedStatus(raw: string): BenchmarkExpectedStatus | null {
  if (raw === "success") return "success";
  if (raw === "refused" || raw === "rejected" || raw === "insufficient_evidence") return "refused";
  if (raw === "waiting_approval") return "waiting_approval";
  return null;
}

export function validateBenchmarkCase(c: unknown): BenchmarkValidationResult {
  const errors: string[] = [];
  if (!isRecord(c)) {
    return { valid: false, errors: ["Benchmark evaluation case must be an object"] };
  }

  // 1. id
  if (typeof c.id !== "string" || c.id.trim().length === 0) {
    errors.push("id must be a non-empty string");
  }

  // 2. name
  if (typeof c.name !== "string" || c.name.trim().length === 0) {
    errors.push("name must be a non-empty string");
  }

  // 3. scenario
  const rawScenario = c.scenario ?? c.category;
  if (typeof rawScenario !== "string" || !normalizeScenarioCategory(rawScenario)) {
    errors.push(`scenario must be one of: ${benchmarkScenarioCategories.join(", ")}`);
  }

  // 4. taskDescription
  if (typeof c.taskDescription !== "string" || c.taskDescription.trim().length === 0) {
    errors.push("taskDescription must be a non-empty string");
  }

  // 5. scopeParameters
  if (!isRecord(c.scopeParameters)) {
    errors.push("scopeParameters must be an object");
  } else {
    const sp = c.scopeParameters;
    if (sp.asin !== undefined && (typeof sp.asin !== "string" || sp.asin.trim().length === 0)) {
      errors.push("scopeParameters.asin must be a non-empty string if provided");
    }
    if (
      sp.asins !== undefined &&
      (!Array.isArray(sp.asins) || sp.asins.some((a) => typeof a !== "string" || a.trim().length === 0))
    ) {
      errors.push("scopeParameters.asins must be an array of non-empty strings if provided");
    }
    if (sp.marketplace !== undefined && typeof sp.marketplace !== "string") {
      errors.push("scopeParameters.marketplace must be a string if provided");
    }
    if (sp.startDate !== undefined && typeof sp.startDate !== "string") {
      errors.push("scopeParameters.startDate must be a string if provided");
    }
    if (sp.endDate !== undefined && typeof sp.endDate !== "string") {
      errors.push("scopeParameters.endDate must be a string if provided");
    }
    if (sp.dateRange !== undefined) {
      if (!isRecord(sp.dateRange) || typeof sp.dateRange.from !== "string" || typeof sp.dateRange.to !== "string") {
        errors.push("scopeParameters.dateRange must be an object with string properties 'from' and 'to'");
      }
    }
    if (
      sp.categoryId !== undefined &&
      sp.categoryId !== null &&
      typeof sp.categoryId !== "number" &&
      typeof sp.categoryId !== "string"
    ) {
      errors.push("scopeParameters.categoryId must be a string, number, or null if provided");
    }
    if (sp.keyword !== undefined && sp.keyword !== null && typeof sp.keyword !== "string") {
      errors.push("scopeParameters.keyword must be a string or null if provided");
    }
    if (sp.sourceType !== undefined && sp.sourceType !== "synthetic" && sp.sourceType !== "authorized_import") {
      errors.push("scopeParameters.sourceType must be 'synthetic' or 'authorized_import' if provided");
    }
  }

  // 6. relevantEvidenceDocumentIds
  const docIds = c.relevantEvidenceDocumentIds ?? c.relevantEvidenceDocIds;
  if (!Array.isArray(docIds) || docIds.some((id) => typeof id !== "string")) {
    errors.push("relevantEvidenceDocumentIds must be an array of strings");
  }

  // 7. mustCheckFacts
  if (!Array.isArray(c.mustCheckFacts)) {
    errors.push("mustCheckFacts must be an array");
  } else {
    c.mustCheckFacts.forEach((fact, idx) => {
      if (!isRecord(fact)) {
        errors.push(`mustCheckFacts[${idx}] must be an object`);
        return;
      }
      if (typeof fact.field !== "string" || fact.field.trim().length === 0) {
        errors.push(`mustCheckFacts[${idx}].field must be a non-empty string`);
      }
      const factVal = fact.expectedValue !== undefined ? fact.expectedValue : fact.value;
      if (factVal === undefined) {
        errors.push(`mustCheckFacts[${idx}].expectedValue is required`);
      }
      if (typeof fact.description !== "string" || fact.description.trim().length === 0) {
        errors.push(`mustCheckFacts[${idx}].description must be a non-empty string`);
      }
      if (
        fact.tolerance !== undefined &&
        (typeof fact.tolerance !== "number" || !Number.isFinite(fact.tolerance) || fact.tolerance < 0)
      ) {
        errors.push(`mustCheckFacts[${idx}].tolerance must be a non-negative finite number if provided`);
      }
      if (fact.currency !== undefined && fact.currency !== null && typeof fact.currency !== "string") {
        errors.push(`mustCheckFacts[${idx}].currency must be a string or null if provided`);
      }
    });
  }

  // 8. acceptableHypotheses
  if (!Array.isArray(c.acceptableHypotheses)) {
    errors.push("acceptableHypotheses must be an array");
  } else {
    c.acceptableHypotheses.forEach((hypo, idx) => {
      if (typeof hypo === "string") {
        if (hypo.trim().length === 0) {
          errors.push(`acceptableHypotheses[${idx}] must not be an empty string`);
        }
      } else if (isRecord(hypo)) {
        const pattern = hypo.claimPattern ?? hypo.pattern;
        if (typeof pattern !== "string" || pattern.trim().length === 0) {
          errors.push(`acceptableHypotheses[${idx}].claimPattern must be a non-empty string`);
        }
      } else {
        errors.push(`acceptableHypotheses[${idx}] must be a string or hypothesis object`);
      }
    });
  }

  // 9. forbiddenAssertions
  if (!Array.isArray(c.forbiddenAssertions)) {
    errors.push("forbiddenAssertions must be an array");
  } else {
    c.forbiddenAssertions.forEach((fa, idx) => {
      if (!isRecord(fa)) {
        errors.push(`forbiddenAssertions[${idx}] must be an object`);
        return;
      }
      const pattern = fa.pattern ?? fa.assertionPattern;
      if (typeof pattern !== "string" || pattern.trim().length === 0) {
        errors.push(`forbiddenAssertions[${idx}].pattern must be a non-empty string`);
      }
      const issueCode = fa.issueCode ?? fa.violationCode;
      if (typeof issueCode !== "string" || issueCode.trim().length === 0) {
        errors.push(`forbiddenAssertions[${idx}].issueCode must be a non-empty string`);
      }
      if (fa.severity !== undefined && fa.severity !== "critical" && fa.severity !== "high") {
        errors.push(`forbiddenAssertions[${idx}].severity must be 'critical' or 'high'`);
      }
    });
  }

  // 10. expectedToolCalls
  if (!Array.isArray(c.expectedToolCalls)) {
    errors.push("expectedToolCalls must be an array");
  } else {
    c.expectedToolCalls.forEach((tool, idx) => {
      if (typeof tool === "string") {
        if (tool.trim().length === 0) {
          errors.push(`expectedToolCalls[${idx}] must not be an empty string`);
        }
      } else if (isRecord(tool)) {
        if (typeof tool.toolName !== "string" || tool.toolName.trim().length === 0) {
          errors.push(`expectedToolCalls[${idx}].toolName must be a non-empty string`);
        }
      } else {
        errors.push(`expectedToolCalls[${idx}] must be a string or tool call object`);
      }
    });
  }

  // 11. expectedStatus
  const statusVal = c.expectedStatus;
  const normalizedStatus = typeof statusVal === "string" ? normalizeExpectedStatus(statusVal) : null;
  if (!normalizedStatus) {
    errors.push(`expectedStatus must be one of: ${benchmarkExpectedStatuses.join(", ")}`);
  }

  // 12. metadata
  const meta = c.metadata ?? c.provenance;
  if (!isRecord(meta)) {
    errors.push("metadata must be an object");
  } else {
    if (meta.sourceType !== "synthetic" && meta.sourceType !== "curated_real") {
      errors.push("metadata.sourceType must be 'synthetic' or 'curated_real'");
    }
    if (typeof meta.reviewer !== "string" || meta.reviewer.trim().length === 0) {
      errors.push("metadata.reviewer must be a non-empty string");
    }
    if (typeof meta.version !== "string" || meta.version.trim().length === 0) {
      errors.push("metadata.version must be a non-empty string");
    }
    if (meta.difficulty !== "easy" && meta.difficulty !== "medium" && meta.difficulty !== "hard") {
      errors.push("metadata.difficulty must be 'easy', 'medium', or 'hard'");
    }
  }

  return { valid: errors.length === 0, errors };
}

export function isBenchmarkEvaluationCase(value: unknown): value is BenchmarkEvaluationCase {
  return validateBenchmarkCase(value).valid;
}

// ---------------------------------------------------------------------------
// Quality Metrics Result & Quality Gate Contracts (Per PROJECT.md)
// ---------------------------------------------------------------------------

export interface RetrievalMetricsResult {
  recallAt5: number;
  mrrAt10: number;
  evaluatedQueries: number;
}

export interface CitationMetricsResult {
  supportRate: number;
  supportedCount: number;
  totalClaims: number;
}

export interface CausalMetricsResult {
  misjudgmentRate: number; // must be 0.00
  interceptedCount: number;
  totalCausalClaims: number;
}

export interface ExecutionMetricsResult {
  taskSuccessRate: number;
  forbiddenAssertionPassRate: number; // must be 1.00
  statusAlignmentRate: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
}

export interface CostMetricsResult {
  isCostComplete: boolean;
  knownEstimatedCostUsd: number;
  estimatedCostUsd: number | null; // strictly null if any unpriced calls
  unpricedCallsCount: number;
}

export interface QualityMetricsResult {
  retrieval: RetrievalMetricsResult;
  citations: CitationMetricsResult;
  causal: CausalMetricsResult;
  execution: ExecutionMetricsResult;
  cost: CostMetricsResult;
  baselineComparison?: {
    keywordBaseline: Partial<QualityMetricsResult>;
    ruleBaseline: Partial<QualityMetricsResult>;
    delta: Record<string, number>;
  };
}

export interface QualityGateThresholds {
  minBenchmarkCases?: number;
  minRecallAt5: number;
  minMrrAt10: number;
  minCitationSupportRate: number;
  maxCausalMisjudgmentRate: number;
  minForbiddenAssertionPassRate: number;
  minTaskSuccessRate: number;
  maxLatencyP95Ms?: number;
  maxOfflineP95LatencyMs?: number;
  requireStrictCostAccounting?: boolean;
}

export const DEFAULT_QUALITY_GATE_THRESHOLDS: QualityGateThresholds = {
  minBenchmarkCases: 36,
  minRecallAt5: 0.85,
  minMrrAt10: 0.80,
  minCitationSupportRate: 0.95,
  maxCausalMisjudgmentRate: 0.00,
  minForbiddenAssertionPassRate: 1.00,
  minTaskSuccessRate: 0.95,
  maxLatencyP95Ms: 500,
  maxOfflineP95LatencyMs: 500,
  requireStrictCostAccounting: true,
};

export interface QualityGateBreach {
  metric: string;
  actual: number | string | null;
  expected: number | string;
  severity: "critical" | "high" | "medium";
  description?: string;
}

export interface QualityGateEvaluationResult {
  passed: boolean;
  exitCode?: 0 | 2;
  metrics?: QualityMetricsResult;
  thresholds?: QualityGateThresholds;
  breaches: QualityGateBreach[];
  summary: string | Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
