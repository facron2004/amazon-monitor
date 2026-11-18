import type {
  AgentEvidenceRef,
  AgentRunOutput,
  AgentToolCall,
  AgentToolEnvelope,
} from "@amazon-monitor/shared";
import { describe, expect, it } from "vitest";
import { verifyAgentRunOutput as verifyReport } from "./agent-report-verifier.js";

const verifiedReference: AgentEvidenceRef = {
  kind: "get_price_history",
  id: "get_price_history:12",
  label: "B000TEST01 price record",
  observedAt: "2026-11-03T10:00:00.000Z",
};

const freshness = {
  status: "fresh",
  checkedAt: "2026-11-03T10:05:00.000Z",
  maxAgeHours: 24,
  oldestEvidenceAt: verifiedReference.observedAt,
  staleSources: [],
  dataGaps: [],
  warnings: [],
} satisfies AgentToolEnvelope["freshness"];

const evidenceRecord = {
  reference: verifiedReference,
  recordType: "price_history" as const,
  recordId: "12",
  marketplace: "US",
  asin: "B000TEST01",
  categoryId: 1,
  categoryName: null,
  keywordId: null,
  date: "2026-11-03",
  currency: "USD",
  values: { currentPrice: 19.99 },
};

function verifyAgentRunOutput(report: AgentRunOutput, calls: AgentToolCall[]) {
  return verifyReport(report, calls, { runId: 1, now: freshness.checkedAt });
}

function toolCall(
  evidenceRefs: AgentEvidenceRef[] = [verifiedReference],
  status: AgentToolCall["status"] = "completed",
): AgentToolCall {
  return {
    id: 1,
    runId: 1,
    stepId: null,
    toolName: "get_price_history",
    arguments: { asin: "B000TEST01", categoryId: 1, marketplace: "US" },
    result: {
      data: [],
      evidenceRefs,
      evidenceRecords: evidenceRefs.map((reference) => ({ ...evidenceRecord, reference })),
      freshness,
      dataGaps: [],
      warnings: [],
    },
    status,
    startedAt: "2026-11-03T10:00:00.000Z",
    completedAt: status === "completed" ? "2026-11-03T10:01:00.000Z" : null,
    errorMessage: status === "failed" ? "Tool failed" : null,
  };
}

function output(
  evidenceRefs: AgentEvidenceRef[] = [verifiedReference],
  snapshotRefs: AgentEvidenceRef[] = [verifiedReference],
  recommendedActions: AgentRunOutput["recommendedActions"] = [],
): AgentRunOutput {
  return {
    schemaVersion: 2,
    reportStatus: "complete",
    summary: "Price evidence is available",
    conclusions: [{
      kind: "fact",
      facts: [{ evidenceId: evidenceRefs[0]?.id ?? "missing", field: "currentPrice", value: 19.99, currency: "USD" }],
      text: "The recorded price is 19.99",
      scope: {
        marketplace: "US",
        asin: "B000TEST01",
        categoryId: 1,
        categoryName: null,
        from: "2026-11-03",
        to: "2026-11-03",
      },
      evidenceRefs,
      snapshotRefs,
      confidence: 0.8,
    }],
    freshness: {
      status: "fresh",
      checkedAt: freshness.checkedAt,
      maxAgeHours: 24,
      oldestEvidenceAt: verifiedReference.observedAt,
      staleSources: [],
      dataGaps: [],
      warnings: [],
    },
    riskNotes: [],
    recommendedActions,
  };
}

function createTaskAction(): AgentRunOutput["recommendedActions"][number] {
  return {
    type: "create_task",
    title: "Review the price change",
    rationale: "Confirm the observed price change before acting.",
    evidenceRefs: [verifiedReference],
    riskLevel: "L1",
    requiresApproval: true,
    payload: {},
  };
}

describe("verifyAgentRunOutput", () => {
  it("canonicalizes verified references and removes duplicate citations", () => {
    const modelReference = {
      ...verifiedReference,
      label: "Model supplied label",
      observedAt: "2026-11-04T10:00:00.000Z",
    };

    const result = verifyAgentRunOutput(
      output([modelReference, modelReference]),
      [toolCall()],
    );

    expect(result.valid).toBe(true);
    expect(result.output.conclusions[0]?.evidenceRefs).toEqual([verifiedReference]);
    expect(result.output.conclusions[0]?.snapshotRefs).toEqual([verifiedReference]);
  });

  it("removes conclusions and actions when a citation was not returned", () => {
    const fabricatedReference = { ...verifiedReference, id: "get_price_history:999" };
    const result = verifyAgentRunOutput(
      output([fabricatedReference], [verifiedReference], [createTaskAction()]),
      [toolCall()],
    );

    expect(result.valid).toBe(false);
    expect(result.output.conclusions).toEqual([]);
    expect(result.output.recommendedActions).toEqual([]);
    expect(result.output.freshness.warnings[0]).toContain("引用校验未通过");
  });

  it("does not accept references from failed tool calls", () => {
    const result = verifyAgentRunOutput(output(), [toolCall([verifiedReference], "failed")]);

    expect(result.valid).toBe(false);
    expect(result.output.conclusions).toEqual([]);
  });

  it("rejects ambiguous evidence IDs returned with conflicting metadata", () => {
    const conflictingReference = { ...verifiedReference, label: "Conflicting record" };
    const result = verifyAgentRunOutput(output(), [
      toolCall(),
      { ...toolCall([conflictingReference]), id: 2 },
    ]);

    expect(result.valid).toBe(false);
    expect(result.output.conclusions).toEqual([]);
  });

  it("rejects non-recollection actions when there are no cited conclusions", () => {
    const noConclusionOutput = {
      ...output([], [], [createTaskAction()]),
      conclusions: [],
    };
    const result = verifyAgentRunOutput(noConclusionOutput, [toolCall()]);

    expect(result.valid).toBe(false);
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("keeps a recollection action when the report has no conclusions", () => {
    const recollectAction: AgentRunOutput["recommendedActions"][number] = {
      type: "recollect",
      title: "Refresh category evidence",
      rationale: "The requested evidence is missing.",
      riskLevel: "L1",
      requiresApproval: true,
      payload: { taskType: "category", targetId: 1, date: "2026-11-03" },
    };
    const noConclusionOutput: AgentRunOutput = {
      ...output([], [], [recollectAction]),
      conclusions: [],
    };
    const result = verifyAgentRunOutput(noConclusionOutput, []);

    expect(result.valid).toBe(true);
    expect(result.output.recommendedActions).toEqual([{ ...recollectAction, evidenceRefs: [] }]);
  });

  it("keeps independently verified conclusions as partial and blocks all non-recollection proposals", () => {
    const report = output(undefined, undefined, [createTaskAction()]);
    const unsupported = structuredClone(report.conclusions[0]!);
    unsupported.facts![0]!.value = 9.99;
    unsupported.text = "Price is 9.99";
    report.conclusions.push(unsupported);
    const result = verifyAgentRunOutput(report, [toolCall()]);
    expect(result.output).toMatchObject({ reportStatus: "partial", recommendedActions: [] });
    expect(result.output.conclusions).toHaveLength(1);
    expect(result).toMatchObject({ factCount: 2, verifiedFactCount: 1 });
  });

  it("does not create proposals for an explicitly partial report even when its observations are valid", () => {
    const report = { ...output(undefined, undefined, [createTaskAction()]), reportStatus: "partial" as const };
    const result = verifyAgentRunOutput(report, [toolCall()]);
    expect(result.valid).toBe(true);
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("regenerates factual prose and the summary from verified observations", () => {
    const report = output();
    report.summary = "BSR changed to 999";
    report.conclusions[0]!.text = "The price proves improved quality";
    const result = verifyAgentRunOutput(report, [toolCall()]);
    expect(result.valid).toBe(true);
    expect(result.output.summary).not.toContain("999");
    expect(result.output.conclusions[0]!.text).toContain("currentPrice=19.99 USD");
    expect(result.output.conclusions[0]!.text).not.toContain("improved quality");
  });

  it("rejects the documented BSR 28 to 9 claim when the records are 28 to 12", () => {
    const call = toolCall();
    const first = { ...evidenceRecord, values: { bsrRank: 28 } };
    const secondReference = { ...verifiedReference, id: "second-snapshot" };
    const second = { ...evidenceRecord, reference: secondReference, recordId: "13", values: { bsrRank: 12 } };
    call.result!.evidenceRefs = [verifiedReference, secondReference];
    call.result!.evidenceRecords = [first, second];
    const report = output([verifiedReference, secondReference], [verifiedReference, secondReference], [createTaskAction()]);
    report.conclusions[0]!.text = "BSR 从 28 到 9";
    report.conclusions[0]!.facts = [
      { evidenceId: verifiedReference.id, field: "bsrRank", value: 28, currency: null },
      { evidenceId: secondReference.id, field: "bsrRank", value: 9, currency: null },
    ];
    const result = verifyAgentRunOutput(report, [call]);
    expect(result.valid).toBe(false);
    expect(result.issues).toContainEqual({ code: "value_mismatch", conclusionIndex: 0 });
    expect(result.output.conclusions).toEqual([]);
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("does not let a fresh peer ASIN conceal stale evidence for the cited ASIN", () => {
    const call = toolCall();
    call.result!.freshness = { ...freshness, checkedAt: "2026-11-04T10:05:00.000Z" };
    call.result!.evidenceRecords!.push({
      ...evidenceRecord,
      reference: { ...verifiedReference, id: "fresh-peer", observedAt: "2026-11-04T10:00:00.000Z" },
      asin: "B000TEST02", date: "2026-11-04",
    });
    const result = verifyReport(output(undefined, undefined, [createTaskAction()]), [call], {
      runId: 1, now: "2026-11-04T10:05:00.000Z", maxAgeHours: 3,
    });
    expect(result.issues).toContainEqual({ code: "stale_evidence", conclusionIndex: null });
    expect(result.output.conclusions[0]!.confidence).toBeLessThanOrEqual(0.49);
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("rejects undated archived evidence rather than treating a legacy reference as a fact", () => {
    const call = toolCall();
    delete call.result!.evidenceRecords;
    const result = verifyAgentRunOutput(output(), [call]);
    expect(result.issues).toContainEqual({ code: "missing_record", conclusionIndex: 0 });
    expect(result.output.reportStatus).toBe("insufficient_evidence");
  });

  it("returns evidence-insufficient for review attribution when only numeric records exist", () => {
    const result = verifyReport(output(undefined, undefined, [createTaskAction()]), [toolCall()], {
      now: freshness.checkedAt, requestInput: "分析 B000TEST01 的差评归因和评论主题",
    });
    expect(result.output.reportStatus).toBe("insufficient_evidence");
    expect(result.output.summary).toContain("评论正文尚未接入");
    expect(result.output.conclusions).toEqual([]);
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("does not infer the currency of a monetary observation from its marketplace", () => {
    const call = toolCall();
    call.result!.evidenceRecords![0]!.currency = null;
    const report = output(undefined, undefined, [createTaskAction()]);
    report.conclusions[0]!.facts![0]!.currency = null;
    const result = verifyAgentRunOutput(report, [call]);
    expect(result.issues).toContainEqual({ code: "missing_currency", conclusionIndex: 0 });
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("blocks an unsupported number in an action even when the conclusion itself is supported", () => {
    const action = { ...createTaskAction(), rationale: "BSR changed to 9" };
    const result = verifyAgentRunOutput(output(undefined, undefined, [action]), [toolCall()]);
    expect(result.issues).toContainEqual({ code: "unstructured_number", conclusionIndex: null });
    expect(result.output.reportStatus).toBe("partial");
    expect(result.output.conclusions).toHaveLength(1);
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("normalizes a proposal's own references to its supporting factual evidence", () => {
    const action = createTaskAction();
    action.evidenceRefs = [{ ...verifiedReference, label: "Model label", observedAt: null }];
    const result = verifyAgentRunOutput(output(undefined, undefined, [action]), [toolCall()]);
    expect(result.valid).toBe(true);
    expect(result.output.recommendedActions[0]?.evidenceRefs).toEqual([verifiedReference]);
  });

  it("keeps a valid observation but blocks a proposal without its own evidence", () => {
    const action = createTaskAction();
    delete action.evidenceRefs;
    const result = verifyAgentRunOutput(output(undefined, undefined, [action]), [toolCall()]);
    expect(result.issues).toContainEqual({ code: "missing_action_evidence", conclusionIndex: null });
    expect(result.output.conclusions).toHaveLength(1);
    expect(result.output.reportStatus).toBe("partial");
    expect(result.output.recommendedActions).toEqual([]);
  });

  it.each([{ relatedAsin: "B000TEST02" }, { relatedCategoryId: 2 }])("rejects a proposal targeting a different entity: %j", (payload) => {
    const action = { ...createTaskAction(), payload };
    const result = verifyAgentRunOutput(output(undefined, undefined, [action]), [toolCall()]);
    expect(result.issues).toContainEqual({ code: "scope_mismatch", conclusionIndex: null });
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("does not use a hypothesis to support an executable proposal", () => {
    const report = output(undefined, undefined, [createTaskAction()]);
    report.conclusions[0]!.kind = "hypothesis";
    const result = verifyAgentRunOutput(report, [toolCall()]);
    expect(result.issues).toContainEqual({ code: "missing_action_evidence", conclusionIndex: null });
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("does not bind an extra citation that supplied none of the conclusion's facts", () => {
    const extra = { ...verifiedReference, id: "extra" };
    const call = toolCall([verifiedReference, extra]);
    const action = { ...createTaskAction(), evidenceRefs: [extra] };
    const report = output([verifiedReference, extra], undefined, [action]);
    const result = verifyAgentRunOutput(report, [call]);
    expect(result.issues).toContainEqual({ code: "missing_action_evidence", conclusionIndex: null });
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("does not borrow a number from another conclusion's unbound evidence", () => {
    const peer = { ...verifiedReference, id: "peer" };
    const call = toolCall();
    call.result!.evidenceRefs.push(peer);
    call.result!.evidenceRecords!.push({ ...evidenceRecord, reference: peer, recordId: "13", asin: "B000TEST02", values: { currentPrice: 29.99 } });
    const action = { ...createTaskAction(), rationale: "Review price 29.99", payload: { relatedAsin: "B000TEST01" } };
    const report = output(undefined, undefined, [action]);
    report.conclusions.push({
      ...structuredClone(report.conclusions[0]!),
      text: "Peer price 29.99", scope: { ...report.conclusions[0]!.scope, asin: "B000TEST02" },
      evidenceRefs: [peer], snapshotRefs: [peer],
      facts: [{ evidenceId: peer.id, field: "currentPrice", value: 29.99, currency: "USD" }],
    });
    const result = verifyAgentRunOutput(report, [call]);
    expect(result.output.conclusions).toHaveLength(2);
    expect(result.issues).toContainEqual({ code: "unstructured_number", conclusionIndex: null });
    expect(result.output.recommendedActions).toEqual([]);
  });

  it("verifies review_voc_insight records with sample numerator/denominator and blocks cross-domain causal claims as facts", () => {
    const vocRef = {
      kind: "review_voc_insight",
      id: "ev1:review_voc_insight:review:water_leak:amazon.com:2026-10-28:2026-11-03:B000TEST01",
      label: "B000TEST01 Review VOC water_leak (4/10)",
      observedAt: "2026-11-03T09:30:00.000Z",
    };
    const vocRecord = {
      reference: vocRef,
      recordType: "review_voc_insight" as const,
      recordId: "review:water_leak:2026-10-28:2026-11-03",
      marketplace: "US",
      asin: "B000TEST01",
      categoryId: null,
      categoryName: null,
      keywordId: null,
      date: "2026-11-03",
      currency: null,
      values: { matchedDocumentCount: 4, eligibleDocumentCount: 10 },
      vocInsight: {
        issueCode: "water_leak" as const,
        documentType: "review" as const,
        periodFrom: "2026-10-28",
        periodTo: "2026-11-03",
        comparisonFrom: "2026-10-21",
        comparisonTo: "2026-10-27",
        sourceType: "authorized_import" as const,
        trend: "unknown" as const,
        taxonomyVersion: "review-voc-v1",
      },
    };
    const call = toolCall();
    call.result!.evidenceRefs.push(vocRef);
    call.result!.evidenceRecords!.push(vocRecord);

    // 1. Valid VOC fact conclusion
    const vocFactReport = output([vocRef], [vocRef], []);
    vocFactReport.conclusions[0]!.scope = {
      marketplace: "US",
      asin: "B000TEST01",
      categoryId: null,
      categoryName: null,
      from: "2026-10-28",
      to: "2026-11-03",
    };
    vocFactReport.conclusions[0]!.facts = [
      { evidenceId: vocRef.id, field: "matchedDocumentCount", value: 4, currency: null },
      { evidenceId: vocRef.id, field: "eligibleDocumentCount", value: 10, currency: null },
    ];
    vocFactReport.conclusions[0]!.text = "漏水匹配 4 / 10";
    const verifiedVocFact = verifyReport(vocFactReport, [call], {
      now: freshness.checkedAt,
      requestInput: "分析 B000TEST01 的 VOC 差评主题",
    });
    expect(verifiedVocFact.valid).toBe(true);
    expect(verifiedVocFact.output.conclusions[0]!.text).toContain("样本=4/10, 趋势=unknown");

    // 2. Cross-domain attribution claimed as fact is rejected with causal_claim_as_fact
    const crossDomainFactReport = output([verifiedReference, vocRef], [verifiedReference, vocRef], []);
    crossDomainFactReport.conclusions[0]!.scope = {
      marketplace: "US",
      asin: "B000TEST01",
      categoryId: 1,
      categoryName: null,
      from: "2026-10-28",
      to: "2026-11-03",
    };
    crossDomainFactReport.conclusions[0]!.facts = [
      { evidenceId: verifiedReference.id, field: "currentPrice", value: 19.99, currency: "USD" },
      { evidenceId: vocRef.id, field: "matchedDocumentCount", value: 4, currency: null },
    ];
    crossDomainFactReport.conclusions[0]!.text = "漏水投诉 4 条导致价格降至 19.99";
    const rejectedCausal = verifyReport(crossDomainFactReport, [call], {
      now: freshness.checkedAt,
      requestInput: "分析 B000TEST01 的 VOC 差评主题",
    });
    expect(rejectedCausal.valid).toBe(false);
    expect(rejectedCausal.issues).toContainEqual({ code: "causal_claim_as_fact", conclusionIndex: 0 });

    // 3. Cross-domain attribution marked as hypothesis is accepted and capped at <= 0.49 confidence
    const hypothesisReport = structuredClone(crossDomainFactReport);
    hypothesisReport.conclusions[0]!.kind = "hypothesis";
    hypothesisReport.conclusions[0]!.confidence = 0.8;
    const acceptedHypothesis = verifyReport(hypothesisReport, [call], {
      now: freshness.checkedAt,
      requestInput: "分析 B000TEST01 的 VOC 差评主题",
    });
    expect(acceptedHypothesis.valid).toBe(true);
    expect(acceptedHypothesis.output.conclusions[0]!.confidence).toBeLessThanOrEqual(0.49);
    expect(acceptedHypothesis.output.conclusions[0]!.text).toContain("假设（待验证）");
  });
});
