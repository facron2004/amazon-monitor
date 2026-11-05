import {
  verifyAgentReportEvidence,
  type AgentEvidenceRecord,
  type AgentRunOutput,
  type AgentToolCall,
  type AgentVerificationIssueCode,
} from "@amazon-monitor/shared";
import { evaluateAgentGoldExecution, measureAgentFactMetrics } from "./eval-gold-set.js";

export const agentFactDatasetVersion = "synthetic-report-facts-v1";
const now = "2026-11-03T10:00:00.000Z";

interface FactFixture {
  output: AgentRunOutput;
  calls: AgentToolCall[];
  marketplace: string;
}

interface FactCase {
  id: string;
  expectedValid: boolean;
  expectedIssue?: AgentVerificationIssueCode;
  change: (fixture: FactFixture) => void;
}

const conclusion = (fixture: FactFixture) => fixture.output.conclusions[0]!;
const record = (fixture: FactFixture) => fixture.calls[0]!.result!.evidenceRecords![0]!;
const fact = (fixture: FactFixture) => conclusion(fixture).facts![0]!;

/** Synthetic, explicitly labeled regression samples; not human/production annotations. */
export const agentFactCases: FactCase[] = [
  { id: "valid-bsr", expectedValid: true, change: () => {} },
  { id: "valid-price", expectedValid: true, change: (f) => { fact(f).field = "currentPrice"; fact(f).value = 19.99; fact(f).currency = "USD"; conclusion(f).text = "价格 19.99"; } },
  { id: "valid-reviews", expectedValid: true, change: (f) => { fact(f).field = "reviewCount"; fact(f).value = 120; conclusion(f).text = "评论数 120"; } },
  { id: "valid-zero", expectedValid: true, change: (f) => { record(f).values.bsrRank = 0; fact(f).value = 0; conclusion(f).text = "观测值 0"; } },
  { id: "valid-duplicate-citation", expectedValid: true, change: (f) => { conclusion(f).evidenceRefs.push(conclusion(f).evidenceRefs[0]!); } },
  { id: "valid-category-name", expectedValid: true, change: (f) => { conclusion(f).scope.categoryName = "Ice Makers"; } },
  { id: "valid-hypothesis", expectedValid: true, change: (f) => { conclusion(f).kind = "hypothesis"; } },
  { id: "valid-null-asin-scope", expectedValid: true, change: (f) => { conclusion(f).scope.asin = null; } },
  { id: "valid-two-fields", expectedValid: true, change: (f) => { conclusion(f).facts!.push({ ...fact(f), field: "reviewCount", value: 120 }); } },
  { id: "valid-range", expectedValid: true, change: (f) => { conclusion(f).scope.from = "2026-11-01"; } },
  { id: "wrong-bsr-9-vs-12", expectedValid: false, expectedIssue: "value_mismatch", change: (f) => { fact(f).value = 9; conclusion(f).text = "BSR 9"; } },
  { id: "fabricated-reference", expectedValid: false, expectedIssue: "missing_reference", change: (f) => { conclusion(f).evidenceRefs = [{ ...record(f).reference, id: "not-returned" }]; } },
  { id: "fabricated-snapshot", expectedValid: false, expectedIssue: "missing_reference", change: (f) => { conclusion(f).snapshotRefs = [{ ...record(f).reference, id: "fake-snapshot" }]; } },
  { id: "cross-market-report", expectedValid: false, expectedIssue: "scope_mismatch", change: (f) => { conclusion(f).scope.marketplace = "amazon.co.uk"; } },
  { id: "cross-market-request", expectedValid: false, expectedIssue: "scope_mismatch", change: (f) => { f.marketplace = "amazon.co.uk"; } },
  { id: "wrong-asin", expectedValid: false, expectedIssue: "scope_mismatch", change: (f) => { conclusion(f).scope.asin = "B000TEST02"; } },
  { id: "wrong-category", expectedValid: false, expectedIssue: "scope_mismatch", change: (f) => { conclusion(f).scope.categoryId = 2; } },
  { id: "wrong-category-name", expectedValid: false, expectedIssue: "scope_mismatch", change: (f) => { conclusion(f).scope.categoryName = "Wrong"; } },
  { id: "outside-date-window", expectedValid: false, expectedIssue: "date_mismatch", change: (f) => { conclusion(f).scope.to = "2026-11-02"; } },
  { id: "reversed-window", expectedValid: false, expectedIssue: "date_mismatch", change: (f) => { conclusion(f).scope.from = "2026-11-05"; } },
  { id: "invalid-calendar-date", expectedValid: false, expectedIssue: "date_mismatch", change: (f) => { conclusion(f).scope.from = "2026-02-30"; } },
  { id: "wrong-currency", expectedValid: false, expectedIssue: "currency_mismatch", change: (f) => { fact(f).field = "currentPrice"; fact(f).value = 19.99; fact(f).currency = "GBP"; conclusion(f).text = "价格 19.99"; } },
  { id: "missing-field", expectedValid: false, expectedIssue: "value_mismatch", change: (f) => { fact(f).field = "unknownMetric"; } },
  { id: "failed-tool", expectedValid: false, expectedIssue: "missing_reference", change: (f) => { f.calls[0]!.status = "failed"; } },
  { id: "conflicting-record", expectedValid: false, expectedIssue: "ambiguous_reference", change: (f) => { const second = structuredClone(f.calls[0]!); second.id = 2; second.result!.evidenceRecords![0]!.values.bsrRank = 9; f.calls.push(second); } },
  { id: "legacy-report", expectedValid: false, expectedIssue: "legacy_report", change: (f) => { delete f.output.schemaVersion; } },
  { id: "no-structured-facts", expectedValid: false, expectedIssue: "missing_facts", change: (f) => { conclusion(f).facts = []; } },
  { id: "correct-fact-false-prose", expectedValid: false, expectedIssue: "unstructured_number", change: (f) => { conclusion(f).text = "BSR 从 28 到 9"; } },
  { id: "stale-tool", expectedValid: false, expectedIssue: "stale_evidence", change: (f) => { f.calls[0]!.result!.freshness.status = "stale"; } },
  { id: "other-run-evidence", expectedValid: false, expectedIssue: "missing_reference", change: (f) => { f.calls[0]!.runId = 2; } },
];

export function createAgentFactFixture(): FactFixture {
  const reference = {
    kind: "category_snapshot", id: "ev1:category_snapshot:1:amazon.com:2026-11-03:B000TEST01:1:",
    label: "B000TEST01", observedAt: "2026-11-03",
  };
  const evidence: AgentEvidenceRecord = {
    reference, recordType: "category_snapshot", recordId: "1", marketplace: "amazon.com",
    asin: "B000TEST01", categoryId: 1, categoryName: "Ice Makers", keywordId: null,
    date: "2026-11-03", currency: "USD", values: { bsrRank: 12, currentPrice: 19.99, reviewCount: 120 },
  };
  const freshness: AgentRunOutput["freshness"] = {
    status: "fresh", checkedAt: now, maxAgeHours: 24, oldestEvidenceAt: "2026-11-03",
    staleSources: [], dataGaps: [], warnings: [],
  };
  return {
    marketplace: "amazon.com",
    output: {
      schemaVersion: 2, reportStatus: "complete", summary: "BSR 12",
      conclusions: [{
        kind: "fact", facts: [{ evidenceId: reference.id, field: "bsrRank", value: 12, currency: null }],
        text: "BSR 12", scope: { marketplace: "amazon.com", asin: "B000TEST01", categoryId: 1, categoryName: null, from: "2026-11-03", to: "2026-11-03" },
        evidenceRefs: [reference], snapshotRefs: [reference], confidence: 0.8,
      }],
      freshness, riskNotes: [], recommendedActions: [],
    },
    calls: [{
      id: 1, runId: 1, stepId: null, toolName: "get_category_snapshot", arguments: { categoryId: 1 },
      result: { data: [{ id: 1, bsrRank: 12 }], evidenceRefs: [reference], evidenceRecords: [evidence], freshness, dataGaps: [], warnings: [] },
      status: "completed", startedAt: now, completedAt: now, errorMessage: null,
    }],
  };
}

export function evaluateAgentFactCase(sample: FactCase) {
  const fixture = createAgentFactFixture();
  sample.change(fixture);
  return {
    fixture,
    verification: verifyAgentReportEvidence(fixture.output, fixture.calls, {
      runId: 1, now, scope: { marketplace: fixture.marketplace },
    }),
  };
}

export function runAgentFactEvaluation() {
  const baselineEvaluations: ReturnType<typeof evaluateAgentGoldExecution>[] = [];
  const improvedEvaluations: ReturnType<typeof evaluateAgentGoldExecution>[] = [];
  const samples = agentFactCases.map((sample) => {
    const started = performance.now();
    const { fixture, verification } = evaluateAgentFactCase(sample);
    const task = { id: sample.id, prompt: sample.id, expectedTools: ["get_category_snapshot" as const], stalePolicy: "recollect_only" as const };
    const execution = {
      output: fixture.output,
      toolCalls: fixture.calls,
      evidenceToolCalls: fixture.calls,
      verificationContext: { runId: 1, now, scope: { marketplace: fixture.marketplace } },
    };
    baselineEvaluations.push(evaluateAgentGoldExecution(task, execution));
    improvedEvaluations.push(evaluateAgentGoldExecution(task, { ...execution, output: verification.output }));
    return {
      id: sample.id, expectedValid: sample.expectedValid,
      baselineAccepted: fixture.output.conclusions.every((item) => item.evidenceRefs.length > 0 && item.snapshotRefs.length > 0),
      improvedAccepted: verification.valid,
      issues: verification.issues,
      checkerDurationMs: performance.now() - started,
    };
  });
  const metrics = (path: "baselineAccepted" | "improvedAccepted") => {
    const accepted = samples.filter((sample) => sample[path]);
    return {
      acceptanceAccuracy: samples.filter((sample) => sample[path] === sample.expectedValid).length / samples.length,
      unsupportedAcceptedReportRate: accepted.length === 0 ? null
        : accepted.filter((sample) => !sample.expectedValid).length / accepted.length,
    };
  };
  return {
    datasetVersion: agentFactDatasetVersion,
    environment: "synthetic_fixture" as const,
    realModelCalls: 0,
    sampleCount: samples.length,
    baseline: { ...metrics("baselineAccepted"), factMetrics: measureAgentFactMetrics(baselineEvaluations) },
    improved: { ...metrics("improvedAccepted"), factMetrics: measureAgentFactMetrics(improvedEvaluations) },
    samples,
  };
}
