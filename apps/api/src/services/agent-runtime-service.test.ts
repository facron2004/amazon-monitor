import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type {
  AgentEvidenceRef,
  AgentRunOutput,
  AgentToolEnvelope,
  DesktopAgentBridgeMessage,
} from "@amazon-monitor/shared";
import { createStore, initSchema } from "../store.js";
import {
  configureDesktopAgentStore,
  configureDesktopAgentTransport,
  receiveDesktopAgentMessage,
} from "./desktop-agent-transport.js";
import {
  AgentRuntimeService,
} from "./agent-runtime-service.js";
import { recoverInterruptedAgentRuns } from "./agent-runtime-recovery.js";

const toolEvidenceReference: AgentEvidenceRef = {
  kind: "get_price_history",
  id: "get_price_history:12",
  label: "B000TEST01 price record",
  observedAt: new Date().toISOString(),
};

function createRuntimeFixture(title: string) {
  const database = new DatabaseSync(":memory:");
  initSchema(database);
  const store = createStore(database);
  const user = store.listUsers()[0]!;
  const session = store.createAgentSession({ orgId: user.orgId, userId: user.id, title });
  const run = store.createAgentRun({
    sessionId: session.id,
    orgId: user.orgId,
    userId: user.id,
    taskType: "investigation",
    input: "Investigate B000TEST01 price history",
    model: "gpt-5.6-sol",
    fallbackModel: "gpt-5.6-terra",
  });
  const sent: DesktopAgentBridgeMessage[] = [];
  configureDesktopAgentStore(store);
  configureDesktopAgentTransport((message) => sent.push(message));
  const runtime = new AgentRuntimeService(store, {
    enabled: true,
    primaryModel: "gpt-5.6-sol",
    fallbackModel: "gpt-5.6-terra",
    reasoningEffort: "medium",
    maxTurns: 10,
    tracingDisabled: true,
  });
  runtime.start(run, { datasets: ["category"], categoryId: 1, marketplace: "US" });
  return { database, store, user, run };
}

function priceEvidenceEnvelope(): AgentToolEnvelope {
  return {
    data: [{ id: 12, asin: "B000TEST01", price: 19.99 }],
    evidenceRecords: [{
      reference: toolEvidenceReference,
      recordType: "price_history",
      recordId: "12",
      marketplace: "US",
      asin: "B000TEST01",
      categoryId: 1,
      categoryName: null,
      keywordId: null,
      date: toolEvidenceReference.observedAt!.slice(0, 10),
      currency: "USD",
      values: { price: 19.99 },
    }],
    evidenceRefs: [toolEvidenceReference],
    freshness: {
      status: "fresh",
      checkedAt: new Date().toISOString(),
      maxAgeHours: 24,
      oldestEvidenceAt: toolEvidenceReference.observedAt,
      staleSources: [],
      dataGaps: [],
      warnings: [],
    },
    dataGaps: [],
    warnings: [],
  };
}

function reportOutput(reference: AgentEvidenceRef): AgentRunOutput {
  return {
    schemaVersion: 2,
    reportStatus: "complete",
    summary: "The observed price is 19.99",
    conclusions: [{
      kind: "fact",
      facts: [{ evidenceId: reference.id, field: "price", value: 19.99, currency: "USD" }],
      text: "The recorded price is 19.99",
      scope: {
        marketplace: "US",
        asin: "B000TEST01",
        categoryId: 1,
        categoryName: null,
        from: toolEvidenceReference.observedAt!.slice(0, 10),
        to: toolEvidenceReference.observedAt!.slice(0, 10),
      },
      evidenceRefs: [reference],
      snapshotRefs: [reference],
      confidence: 0.8,
    }],
    freshness: {
      status: "fresh",
      checkedAt: "2026-11-03T10:05:00.000Z",
      maxAgeHours: 24,
      oldestEvidenceAt: toolEvidenceReference.observedAt,
      staleSources: [],
      dataGaps: [],
      warnings: [],
    },
    riskNotes: [],
    recommendedActions: [{
      type: "create_task",
      title: "Review the price change",
      rationale: "Confirm the observed price change before acting.",
      evidenceRefs: [reference],
      riskLevel: "L1",
      requiresApproval: true,
      payload: {},
    }],
  };
}

async function sendPriceToolEvidence(runId: number, envelope: AgentToolEnvelope): Promise<void> {
  await receiveDesktopAgentMessage({
    type: "agent.run.event",
    runId,
    eventType: "tool.started",
    payload: {
      callKey: "price-call",
      toolName: "get_price_history",
      arguments: { asin: "B000TEST01", categoryId: 1, marketplace: "US" },
    },
  });
  await receiveDesktopAgentMessage({
    type: "agent.run.event",
    runId,
    eventType: "tool.completed",
    payload: { callKey: "price-call", result: envelope },
  });
}

describe("AgentRuntimeService terminal events", () => {
  it("enables the desktop runtime only for a configured active connection", async () => {
    const database = new DatabaseSync(":memory:");
    initSchema(database);
    const store = createStore(database);
    const runtime = new AgentRuntimeService(store, {
      enabled: false,
      primaryModel: "disabled-model",
      fallbackModel: "disabled-fallback",
      reasoningEffort: "medium",
      maxTurns: 10,
      tracingDisabled: true,
    });

    await receiveDesktopAgentMessage({
      type: "agent.connection.active",
      connection: {
        id: "oauth",
        name: "ChatGPT",
        provider: "chatgpt-oauth",
        apiMode: "responses",
        baseUrl: null,
        primaryModel: "gpt-5.6-sol",
        fallbackModel: "gpt-5.6-terra",
        reasoningEnabled: true,
        configured: false,
      },
    });
    expect(runtime.effectiveConfig).toMatchObject({
      enabled: false,
      primaryModel: "gpt-5.6-sol",
    });

    await receiveDesktopAgentMessage({
      type: "agent.connection.active",
      connection: {
        id: "oauth",
        name: "ChatGPT",
        provider: "chatgpt-oauth",
        apiMode: "responses",
        baseUrl: null,
        primaryModel: "gpt-5.6-sol",
        fallbackModel: "gpt-5.6-terra",
        reasoningEnabled: true,
        configured: true,
      },
    });
    expect(runtime.effectiveConfig).toMatchObject({
      enabled: true,
      fallbackModel: "gpt-5.6-terra",
    });

    await receiveDesktopAgentMessage({
      type: "agent.connection.active",
      connection: null,
    });
    database.close();
  });

  it("persists a terminal event so SSE clients refresh the failed run", async () => {
    const database = new DatabaseSync(":memory:");
    initSchema(database);
    const store = createStore(database);
    const user = store.listUsers()[0]!;
    const session = store.createAgentSession({
      orgId: user.orgId,
      userId: user.id,
      title: "Terminal event",
    });
    const run = store.createAgentRun({
      sessionId: session.id,
      orgId: user.orgId,
      userId: user.id,
      taskType: "investigation",
      input: "Investigate B000TEST01",
      model: "gpt-5.6-sol",
      fallbackModel: "gpt-5.6-terra",
    });
    const sent: DesktopAgentBridgeMessage[] = [];
    configureDesktopAgentStore(store);
    configureDesktopAgentTransport((message) => sent.push(message));
    const runtime = new AgentRuntimeService(store, {
      enabled: true,
      primaryModel: "gpt-5.6-sol",
      fallbackModel: "gpt-5.6-terra",
      reasoningEffort: "medium",
      maxTurns: 10,
      tracingDisabled: true,
    });

    runtime.start(run, { datasets: ["category"], categoryId: 1 });
    expect(sent[0]).toMatchObject({ type: "agent.run.start", run: { id: run.id } });
    await receiveDesktopAgentMessage({
      type: "agent.run.fail",
      runId: run.id,
      errorMessage: "model unavailable",
    });

    expect(store.getAgentRun(run.id, user.orgId)).toMatchObject({
      status: "failed",
      errorMessage: "model unavailable",
    });
    expect(store.listAgentRunEvents(run.id).at(-1)).toMatchObject({
      type: "run.failed",
      payload: { errorMessage: "model unavailable" },
    });
    database.close();
  });

  it("downgrades unverifiable reports before creating action proposals", async () => {
    const { database, store, user, run } = createRuntimeFixture("Reject unsupported report");
    await sendPriceToolEvidence(run.id, priceEvidenceEnvelope());
    await receiveDesktopAgentMessage({
      type: "agent.run.complete",
      runId: run.id,
      output: reportOutput({ ...toolEvidenceReference, id: "get_price_history:999" }),
    });

    const completedRun = store.getAgentRun(run.id, user.orgId);
    expect(completedRun).toMatchObject({
      status: "completed",
      output: {
        conclusions: [],
        recommendedActions: [],
        summary: expect.stringContaining("引用校验未通过"),
      },
    });
    expect(store.listActionProposals({ orgId: user.orgId, runId: run.id })).toEqual([]);
    expect(store.listAgentRunEvents(run.id).some((event) =>
      event.type === "report.evidence_validation_failed"
      && Number(event.payload.issueCount) >= 2,
    )).toBe(true);
    database.close();
  });

  it("uses stored tool references for valid reports before creating proposals", async () => {
    const { database, store, user, run } = createRuntimeFixture("Accept supported report");
    await sendPriceToolEvidence(run.id, priceEvidenceEnvelope());
    await receiveDesktopAgentMessage({
      type: "agent.run.complete",
      runId: run.id,
      output: reportOutput({
        ...toolEvidenceReference,
        label: "Model supplied label",
        observedAt: "2026-11-04T10:00:00.000Z",
      }),
    });

    const completedRun = store.getAgentRun(run.id, user.orgId);
    expect(completedRun).toMatchObject({
      status: "waiting_approval",
      output: {
        conclusions: [{
          evidenceRefs: [toolEvidenceReference],
          snapshotRefs: [toolEvidenceReference],
        }],
      },
    });
    expect(store.listActionProposals({ orgId: user.orgId, runId: run.id })).toEqual([
      expect.objectContaining({ evidenceRefs: [toolEvidenceReference] }),
    ]);
    expect(store.listAgentRunEvents(run.id).some((event) =>
      event.type === "report.evidence_validation_failed",
    )).toBe(false);
    database.close();
  });

  it.each(["wrong_value", "wrong_marketplace"])("blocks %s from becoming an action proposal or chat summary", async (fault) => {
    const { database, store, user, run } = createRuntimeFixture("Reject incorrect fact");
    try {
      await sendPriceToolEvidence(run.id, priceEvidenceEnvelope());
      const report = reportOutput(toolEvidenceReference);
      if (fault === "wrong_value") {
        report.conclusions[0]!.facts![0]!.value = 9.99;
        report.conclusions[0]!.text = "Price 9.99";
      } else {
        report.conclusions[0]!.scope.marketplace = "UK";
      }
      await receiveDesktopAgentMessage({ type: "agent.run.complete", runId: run.id, output: report });
      expect(store.getAgentRun(run.id, user.orgId)?.output).toMatchObject({
        reportStatus: "insufficient_evidence", conclusions: [], recommendedActions: [],
      });
      expect(store.listActionProposals({ orgId: user.orgId, runId: run.id })).toEqual([]);
      expect(store.listAgentMessages(run.sessionId).at(-1)?.content).toContain("引用校验未通过");
      await receiveDesktopAgentMessage({ type: "agent.run.complete", runId: run.id, output: report });
      expect(store.listActionProposals({ orgId: user.orgId, runId: run.id })).toEqual([]);
    } finally {
      database.close();
    }
  });

  it("fails a run when the desktop Agent bridge closes during dispatch", () => {
    const database = new DatabaseSync(":memory:");
    initSchema(database);
    const store = createStore(database);
    const user = store.listUsers()[0]!;
    const session = store.createAgentSession({
      orgId: user.orgId,
      userId: user.id,
      title: "Dispatch failure",
    });
    const run = store.createAgentRun({
      sessionId: session.id,
      orgId: user.orgId,
      userId: user.id,
      taskType: "investigation",
      input: "Investigate dispatch failure",
      model: "gpt-5.6-sol",
      fallbackModel: "gpt-5.6-terra",
    });
    configureDesktopAgentStore(store);
    configureDesktopAgentTransport(() => {
      throw new Error("Agent bridge is closed");
    });
    const runtime = new AgentRuntimeService(store, {
      enabled: true,
      primaryModel: "gpt-5.6-sol",
      fallbackModel: "gpt-5.6-terra",
      reasoningEffort: "medium",
      maxTurns: 10,
      tracingDisabled: true,
    });

    runtime.start(run, { datasets: ["category"], categoryId: 1 });

    expect(store.getAgentRun(run.id, user.orgId)).toMatchObject({
      status: "failed",
      errorMessage: "Agent bridge is closed",
    });
    expect(store.listAgentRunEvents(run.id).at(-1)).toMatchObject({
      type: "run.failed",
      payload: { errorMessage: "Agent bridge is closed" },
    });
    database.close();
  });

  it("keeps a cancelled run terminal when a late desktop event arrives", async () => {
    const database = new DatabaseSync(":memory:");
    initSchema(database);
    const store = createStore(database);
    const user = store.listUsers()[0]!;
    const session = store.createAgentSession({
      orgId: user.orgId,
      userId: user.id,
      title: "Cancellation race",
    });
    const run = store.createAgentRun({
      sessionId: session.id,
      orgId: user.orgId,
      userId: user.id,
      taskType: "investigation",
      input: "Investigate cancellation",
      model: "gpt-5.6-sol",
      fallbackModel: "gpt-5.6-terra",
    });
    configureDesktopAgentStore(store);
    configureDesktopAgentTransport(() => undefined);
    const runtime = new AgentRuntimeService(store, {
      enabled: true,
      primaryModel: "gpt-5.6-sol",
      fallbackModel: "gpt-5.6-terra",
      reasoningEffort: "medium",
      maxTurns: 10,
      tracingDisabled: true,
    });

    runtime.start(run, { datasets: ["category"], categoryId: 1 });
    expect(runtime.cancel(run.id, user.orgId)).toMatchObject({ status: "cancelled" });
    await receiveDesktopAgentMessage({
      type: "agent.run.event",
      runId: run.id,
      eventType: "tool.started",
      payload: { toolName: "get_category_snapshot" },
    });

    expect(store.getAgentRun(run.id, user.orgId)).toMatchObject({
      status: "cancelled",
    });
    await receiveDesktopAgentMessage({
      type: "agent.run.fail",
      runId: run.id,
      errorMessage: "late bridge failure",
    });

    expect(store.getAgentRun(run.id, user.orgId)).toMatchObject({
      status: "cancelled",
    });
    expect(store.listAgentRunEvents(run.id).some((event) => event.type === "run.failed")).toBe(false);
    database.close();
  });

  it("fails interrupted runtime state without replaying collection recovery", () => {
    const database = new DatabaseSync(":memory:");
    initSchema(database);
    const store = createStore(database);
    const user = store.listUsers()[0]!;
    const session = store.createAgentSession({
      orgId: user.orgId,
      userId: user.id,
      title: "Restart reconciliation",
    });
    const interrupted = store.createAgentRun({
      sessionId: session.id,
      orgId: user.orgId,
      userId: user.id,
      taskType: "investigation",
      input: "Interrupted analysis",
      model: "gpt-5.6-sol",
      fallbackModel: "gpt-5.6-terra",
    });
    store.updateAgentRun(interrupted.id, user.orgId, {
      status: "running_tools",
    });
    const step = store.createAgentStep({
      runId: interrupted.id,
      title: "Analyze evidence",
    });
    const toolCall = store.createAgentToolCall({
      runId: interrupted.id,
      stepId: step.id,
      toolName: "get_asin_history",
      arguments: { asin: "B000TEST01" },
    });
    const recovery = store.createAgentRun({
      sessionId: session.id,
      orgId: user.orgId,
      userId: user.id,
      taskType: "recovery",
      input: "Wait for collection",
      model: "gpt-5.6-sol",
      fallbackModel: "gpt-5.6-terra",
      recoveryOfRunId: interrupted.id,
    });
    store.appendAgentRunEvent({
      runId: recovery.id,
      type: "recovery.waiting_for_collection",
      payload: { jobId: 42 },
    });

    expect(recoverInterruptedAgentRuns(store)).toBe(1);
    expect(store.getAgentRun(interrupted.id, user.orgId)).toMatchObject({
      status: "failed",
      errorMessage: expect.stringContaining("API process restart"),
    });
    expect(store.listAgentSteps(interrupted.id)[0]).toMatchObject({
      status: "failed",
    });
    expect(store.listAgentToolCalls(interrupted.id)[0]).toMatchObject({
      id: toolCall.id,
      status: "failed",
    });
    expect(store.listAgentRunEvents(interrupted.id).at(-1)).toMatchObject({
      type: "run.interrupted",
      payload: { replayed: false },
    });
    expect(store.getAgentRun(recovery.id, user.orgId)).toMatchObject({
      status: "created",
    });
    database.close();
  });

  it("persists search_review_evidence and analyze_review_insights tool calls from runtime audit events", async () => {
    const { database, store, run } = createRuntimeFixture("Review and VOC tool persistence");
    try {
      for (const toolName of ["search_review_evidence", "analyze_review_insights"] as const) {
        const callKey = `call-${toolName}`;
        await receiveDesktopAgentMessage({
          type: "agent.run.event",
          runId: run.id,
          eventType: "tool.started",
          payload: {
            callKey,
            toolName,
            arguments: { marketplace: "amazon.com", asins: ["B000TEST01"] },
          },
        });
        await receiveDesktopAgentMessage({
          type: "agent.run.event",
          runId: run.id,
          eventType: "tool.completed",
          payload: {
            callKey,
            result: priceEvidenceEnvelope(),
          },
        });
      }
      const calls = store.listAgentToolCalls(run.id);
      expect(calls.map((item) => item.toolName)).toEqual([
        "search_review_evidence",
        "analyze_review_insights",
      ]);
      expect(calls.every((item) => item.status === "completed")).toBe(true);
    } finally {
      database.close();
    }
  });
});
