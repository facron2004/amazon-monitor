import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";
import { buildAgentRuntimeQuality } from "./agent-quality-service.js";
import { getAgentRunMetering, readAgentPages } from "./agent-metering-service.js";

describe("Agent windowed metering and feedback", () => {
  let db: DatabaseSync;
  let store: ReturnType<typeof createStore>;
  const now = "2026-11-04T10:00:00.000Z";
  beforeEach(() => { db = new DatabaseSync(":memory:"); initSchema(db); store = createStore(db); });
  afterEach(() => db.close());
  function makeRun(orgId = 1, userId = 1) {
    const session = store.createAgentSession({ orgId, userId, title: "Quality fixture" });
    const run = store.createAgentRun({ orgId, userId, sessionId: session.id, input: "Test", taskType: "query", model: "test", fallbackModel: "fallback" });
    db.prepare("UPDATE agent_runs SET created_at = ?, completed_at = ? WHERE id = ?").run("2026-11-04T09:00:00.000Z", "2026-11-04T09:00:10.000Z", run.id);
    return store.getAgentRun(run.id, orgId)!;
  }
  function proposal(runId: number, key: string) {
    const result = store.createActionProposal({ orgId: 1, runId, actionType: "create_task", title: key, payload: { title: key }, riskLevel: "L2", idempotencyKey: key });
    db.prepare("UPDATE action_proposals SET created_at = ? WHERE id = ?").run("2026-11-04T09:01:00.000Z", result.id);
    return result;
  }
  function stampApprovals() { db.prepare("UPDATE action_approvals SET created_at = ?").run("2026-11-04T09:02:00.000Z"); }
  it("keeps no-data rates and historical token/cost totals unknown", () => {
    expect(buildAgentRuntimeQuality(store, 1, 30, now)).toMatchObject({ runCount: 0, adoptionRate: null, modificationRate: null, inputTokens: null, estimatedCostUsd: null });
    const run = makeRun();
    store.appendAgentRunEvent({ runId: run.id, type: "model.started", payload: { model: "old" } });
    db.prepare("UPDATE agent_run_events SET created_at = ?").run("2026-11-04T09:00:01.000Z");
    expect(buildAgentRuntimeQuality(store, 1, 7, now)).toMatchObject({ runCount: 1, modelAttemptCount: 1, usageIncompleteRunCount: 1, inputTokens: null, estimatedCostUsd: null, e2eP95Ms: 10000 });
  });
  it("counts modified proposal families once and persists trimmed rejection reasons", () => {
    const run = makeRun();
    const original = proposal(run.id, "original");
    const revised = store.modifyActionProposal(original.id, 1, original.expectedVersion, { userId: 1, title: "Revised", payload: { title: "Revised" }, reason: "Clarify scope" })!;
    db.prepare("UPDATE action_proposals SET created_at = ?").run("2026-11-04T09:01:00.000Z");
    store.decideActionProposal(revised.replacement.id, 1, revised.replacement.expectedVersion, { userId: 1, decision: "approved" });
    const rejected = proposal(run.id, "rejected");
    store.decideActionProposal(rejected.id, 1, rejected.expectedVersion, { userId: 1, decision: "rejected", reason: "  Evidence missing  " });
    proposal(run.id, "pending"); stampApprovals();
    expect(buildAgentRuntimeQuality(store, 1, 30, now)).toMatchObject({ proposalCount: 3, decidedProposalCount: 2, adoptedProposalCount: 1,
      modifiedProposalCount: 1, rejectedProposalCount: 1, adoptionRate: 50, modificationRate: 33.33, rejectionReasons: [{ reason: "Evidence missing", count: 1 }] });
  });
  it("uses run-created UTC cohorts and excludes other tenants and future approvals", () => {
    const run = makeRun(); const old = makeRun();
    db.prepare("UPDATE agent_runs SET created_at = ? WHERE id = ?").run("2026-10-01T00:00:00.000Z", old.id);
    const org = store.createOrganization({ name: "Other quality tenant" });
    const user = store.createUser({ orgId: org.id, username: "other-quality", password: "password-1234", role: "admin" }); makeRun(org.id, user.id);
    const decision = proposal(run.id, "future-rejection");
    store.decideActionProposal(decision.id, 1, decision.expectedVersion, { userId: 1, decision: "rejected", reason: "future" });
    db.prepare("UPDATE action_approvals SET created_at = ?").run("2026-11-05T00:00:00.000Z");
    expect(buildAgentRuntimeQuality(store, 1, 7, now)).toMatchObject({ runCount: 1, rejectedProposalCount: 0, decidedProposalCount: 0 });
    expect(buildAgentRuntimeQuality(store, 1, 90, now).runCount).toBe(2);
  });
  it("deduplicates usage notifications, snapshots prices and reads beyond 1000 events", () => {
    const run = makeRun();
    const price = { inputUsdPerMillion: 2, cachedInputUsdPerMillion: 1, outputUsdPerMillion: 10 };
    store.appendAgentRunEvent({ runId: run.id, type: "model.started", payload: { callId: "first", model: "test", provider: "openai", pricing: price } });
    for (let index = 0; index < 1001; index += 1) store.appendAgentRunEvent({ runId: run.id, type: "model.usage", payload: { callId: "first",
      usage: { inputTokens: 100, cachedInputTokens: 40, outputTokens: 20, totalTokens: 120, requests: 1, complete: true } } });
    const meter = getAgentRunMetering(store, run);
    expect(meter).toMatchObject({ inputTokens: 100, totalTokens: 120, modelAttemptCount: 1, usageComplete: true });
    expect(meter.estimatedCostUsd).toBeCloseTo(0.00036, 10);
    const offsets: number[] = [];
    expect(readAgentPages((offset) => { offsets.push(offset); return Array.from({ length: offset === 0 ? 1000 : 1 }, () => offset); })).toHaveLength(1001);
    expect(offsets).toEqual([0, 1000]);
  });
  it("does not confuse a legacy AI run ID with the interactive Agent task source", () => {
    const run = makeRun();
    for (const sourceType of ["agent_run", "ai_run"] as const) {
      const task = store.createTask({ orgId: 1, sourceType, sourceId: String(run.id), title: "Review task", taskType: "general" });
      db.prepare("UPDATE tasks SET created_at = ?, reviewed_at = ?, review_result = ? WHERE id = ?")
        .run("2026-11-04T09:03:00.000Z", "2026-11-04T09:04:00.000Z", sourceType === "agent_run" ? "CONFIRMED" : "REJECTED", task.id);
    }
    expect(buildAgentRuntimeQuality(store, 1, 7, now)).toMatchObject({ reviewedTaskCount: 1, confirmedTaskCount: 1, taskConfirmationRate: 100 });
  });

  it("rolls up review embedding calls from search_review_evidence tool calls into run metering and runtime quality", () => {
    const run = makeRun();
    const price = { inputUsdPerMillion: 2, cachedInputUsdPerMillion: 1, outputUsdPerMillion: 10 };
    store.appendAgentRunEvent({ runId: run.id, type: "model.started", payload: { callId: "m-1", model: "test", provider: "openai", pricing: price } });
    store.appendAgentRunEvent({ runId: run.id, type: "model.usage", payload: { callId: "m-1",
      usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 20, totalTokens: 120, requests: 1, complete: true } } });
    db.prepare("UPDATE agent_run_events SET created_at = ? WHERE run_id = ?").run("2026-11-04T09:00:02.000Z", run.id);

    store.startReviewEmbeddingCall({
      id: "emb-run-1",
      orgId: 1,
      sourceType: "authorized_import",
      providerId: "openai",
      model: "text-embedding-3-small",
      dimension: 3,
      purpose: "query",
      inputCount: 1,
      attempt: 1,
      usdPerMillionInputTokens: 0.02,
      startedAt: "2026-11-04T09:00:03.000Z",
    });
    store.finishReviewEmbeddingCall(1, "emb-run-1", {
      status: "succeeded",
      inputTokens: 500,
      totalTokens: 500,
      estimatedCostUsd: 0.00001,
      errorCode: null,
      completedAt: "2026-11-04T09:00:04.000Z",
    });

    const toolCall = store.createAgentToolCall({ runId: run.id, toolName: "search_review_evidence", arguments: { query: "leak" } });
    store.completeAgentToolCall(toolCall.id, {
      status: "completed",
      result: {
        data: { embedding: { status: "used", callIds: ["emb-run-1"] } },
        evidenceRefs: [],
        freshness: { status: "fresh", checkedAt: "2026-11-04T09:00:04.000Z", maxAgeHours: 24, oldestEvidenceAt: null, staleSources: [], dataGaps: [], warnings: [] },
        dataGaps: [],
        warnings: [],
      },
    });
    db.prepare("UPDATE agent_tool_calls SET started_at = ?, completed_at = ? WHERE id = ?")
      .run("2026-11-04T09:00:03.000Z", "2026-11-04T09:00:04.000Z", toolCall.id);

    const meter = getAgentRunMetering(store, run, now);
    expect(meter).toMatchObject({
      embeddingCallCount: 1,
      embeddingInputTokens: 500,
      unpricedEmbeddingCallCount: 0,
    });
    expect(meter.embeddingEstimatedCostUsd).toBeCloseTo(0.00001, 10);
    expect(meter.estimatedCostUsd).toBeCloseTo(0.00041, 10);

    const quality = buildAgentRuntimeQuality(store, 1, 7, now);
    expect(quality).toMatchObject({
      embeddingCallCount: 1,
      embeddingInputTokens: 500,
      unpricedEmbeddingCallCount: 0,
    });
    expect(quality.embeddingEstimatedCostUsd).toBeCloseTo(0.00001, 10);
    expect(quality.estimatedCostUsd).toBeCloseTo(0.00041, 10);
  });
});
