import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRuntimePersistence, AmazonAgentRunRequest } from "@amazon-monitor/agent";
import type { AgentRun, AgentRunOutput } from "@amazon-monitor/shared";
import { createStore, initSchema } from "../store.js";
import { AgentRuntimeService } from "./agent-runtime-service.js";

const simulated = vi.hoisted(() => ({ execute: vi.fn(), desktop: vi.fn(), dispatch: vi.fn(), cancel: vi.fn() }));
vi.mock("@amazon-monitor/agent", async (importOriginal) => ({
  ...await importOriginal<typeof import("@amazon-monitor/agent")>(),
  executeAmazonAgentRun: simulated.execute,
}));
vi.mock("./desktop-agent-transport.js", () => ({
  hasDesktopAgentTransport: simulated.desktop,
  getDesktopAgentConnection: () => null,
  startDesktopAgentRun: simulated.dispatch,
  cancelDesktopAgentRun: simulated.cancel,
}));

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  vi.useRealTimers();
  Object.values(simulated).forEach((mock) => mock.mockReset());
});

function fixture(desktop: boolean) {
  const db = new DatabaseSync(":memory:");
  initSchema(db);
  const store = createStore(db);
  const user = store.listUsers()[0]!;
  const session = store.createAgentSession({ orgId: user.orgId, userId: user.id, title: "Deadline" });
  const run = store.createAgentRun({
    sessionId: session.id, orgId: user.orgId, userId: user.id, taskType: "query",
    input: "Check category", model: "test-model", fallbackModel: "test-fallback",
  });
  let persistence!: AgentRuntimePersistence;
  let signal: AbortSignal | undefined;
  simulated.desktop.mockReturnValue(desktop);
  simulated.dispatch.mockImplementation((_run: AgentRun, _scope: unknown, _config: unknown, value: AgentRuntimePersistence) => {
    persistence = value;
  });
  simulated.execute.mockImplementation((_config: unknown, _backend: unknown, value: AgentRuntimePersistence, request: AmazonAgentRunRequest) => {
    persistence = value;
    signal = request.context.signal;
    return new Promise<AgentRunOutput>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new Error("Aborted")), { once: true });
    });
  });
  const runtime = new AgentRuntimeService(store, {
    enabled: true, primaryModel: "test-model", fallbackModel: "test-fallback",
    reasoningEffort: "medium", maxTurns: 10, maxRunDurationMs: 1_000, tracingDisabled: true,
  });
  cleanup = () => { runtime.cancel(run.id, user.orgId); db.close(); };
  vi.useFakeTimers();
  runtime.start(run, { datasets: ["category"], categoryId: 1 });
  return { store, run, user, runtime, persistence, signal };
}

function emptyReport(): AgentRunOutput {
  return {
    schemaVersion: 2, reportStatus: "insufficient_evidence", summary: "No evidence", conclusions: [],
    freshness: { status: "fresh", checkedAt: new Date().toISOString(), maxAgeHours: 24, oldestEvidenceAt: null, staleSources: [], dataGaps: [], warnings: [] },
    riskNotes: [], recommendedActions: [],
  };
}

describe.each([false, true])("Agent runtime deadline, desktop=%s", (desktop) => {
  it("times out the whole run, closes running tools, and ignores late output", async () => {
    const { store, run, user, persistence, signal } = fixture(desktop);
    persistence.appendEvent(run.id, "tool.started", { callKey: "pending", toolName: "get_category_snapshot", arguments: { categoryId: 1 } });
    await vi.advanceTimersByTimeAsync(1_001);
    expect(store.getAgentRun(run.id, user.orgId)).toMatchObject({ status: "failed", output: null, errorMessage: "Agent run exceeded 1000ms" });
    expect(store.listAgentToolCalls(run.id)[0]?.status).toBe("failed");
    expect(store.listAgentRunEvents(run.id).filter((event) => event.type === "run.timed_out")).toHaveLength(1);
    if (desktop) expect(simulated.cancel).toHaveBeenCalledWith(run.id);
    else expect(signal?.aborted).toBe(true);
    persistence.complete(run.id, {
      ...emptyReport(), recommendedActions: [{
        type: "recollect", title: "Recollect", rationale: "Missing evidence", evidenceRefs: [],
        riskLevel: "L2", requiresApproval: true, payload: { taskType: "category", targetId: 1, date: "2026-11-04" },
      }],
    });
    persistence.fail(run.id, "Late failure");
    expect(store.getAgentRun(run.id, user.orgId)?.errorMessage).toBe("Agent run exceeded 1000ms");
    expect(store.listActionProposals({ orgId: user.orgId, runId: run.id })).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["complete", "cancel"])("clears the deadline after %s", async (terminal) => {
    const { store, run, user, runtime, persistence } = fixture(desktop);
    if (terminal === "complete") persistence.complete(run.id, emptyReport());
    else runtime.cancel(run.id, user.orgId);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.getAgentRun(run.id, user.orgId)?.status).toBe(terminal === "complete" ? "completed" : "cancelled");
    expect(store.listAgentRunEvents(run.id).some((event) => event.type === "run.timed_out")).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("dispatches a claimed run only once", () => {
    const { run, runtime } = fixture(desktop);
    runtime.start(run, { datasets: ["category"], categoryId: 1 });
    expect(desktop ? simulated.dispatch : simulated.execute).toHaveBeenCalledTimes(1);
  });
});
