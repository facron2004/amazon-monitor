import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { AgentRun, AgentEvidenceRecord } from "@amazon-monitor/shared";
import { agentApi, type AgentSessionDetail, type StartAgentRunInput } from "../api-agent";
import { useAgentWorkspaceStore } from "./agentWorkspace";

const input: StartAgentRunInput = { input: "Check rank", taskType: "query", freshness: { datasets: ["category"], categoryId: 1 } };
const run: AgentRun = {
  id: 1, sessionId: 1, orgId: 1, userId: 1, taskType: "query", input: input.input,
  status: "planning", model: "test-model", fallbackModel: "test-fallback", output: null,
  errorMessage: null, recoveryOfRunId: null, createdAt: "2026-11-04", updatedAt: "2026-11-04", completedAt: null,
};
function session(): AgentSessionDetail {
  return { id: 1, orgId: 1, userId: 1, title: "Retry", status: "active", createdAt: "2026-11-04", updatedAt: "2026-11-04", messages: [], runs: [] };
}

beforeEach(() => {
  vi.restoreAllMocks();
  setActivePinia(createPinia());
  vi.spyOn(agentApi, "getRun").mockImplementation(async (id) => ({ ...run, id, events: [], proposals: [] }));
  vi.spyOn(agentApi, "subscribeRun").mockReturnValue(() => {});
});

describe("Agent workspace request retries", () => {
  it("ignores an archived evidence response after the viewer is closed", async () => {
    const store = useAgentWorkspaceStore();
    store.activeRun = { ...run, events: [], proposals: [] };
    let finish!: (value: AgentEvidenceRecord) => void;
    vi.spyOn(agentApi, "getEvidence").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const pending = store.openEvidence({ kind: "review_document", id: "ev1:review", label: "Review", observedAt: null });
    store.closeEvidence();
    finish({ reference: { kind: "review_document", id: "ev1:review", label: "Review", observedAt: null }, recordType: "review_document",
      recordId: "1", marketplace: "amazon.com", asin: "B0SYNTH001", categoryId: null, categoryName: null, keywordId: null, date: "2026-11-01", currency: null, values: {} });
    await pending;
    expect(store.selectedEvidence).toBeNull(); expect(store.evidenceLoading).toBe(false);
  });
  it("reuses the key after an uncertain POST, but assigns a new key to a later intentional submission", async () => {
    const store = useAgentWorkspaceStore();
    store.selectedSession = session();
    const post = vi.spyOn(agentApi, "startRun").mockRejectedValueOnce(new Error("Connection lost"))
      .mockResolvedValueOnce(run).mockResolvedValueOnce({ ...run, id: 2 });
    await store.startRun(input);
    expect(store.error).toBe("Connection lost");
    await store.startRun(input);
    expect(post.mock.calls[1]![1].idempotencyKey).toBe(post.mock.calls[0]![1].idempotencyKey);
    expect(post.mock.calls[0]![1].idempotencyKey).toBeTruthy();
    await store.startRun(input);
    expect(post.mock.calls[2]![1].idempotencyKey).not.toBe(post.mock.calls[1]![1].idempotencyKey);
  });

  it("does not duplicate a known run when the first detail refresh failed", async () => {
    const store = useAgentWorkspaceStore();
    store.selectedSession = session();
    const post = vi.spyOn(agentApi, "startRun").mockResolvedValue(run);
    vi.mocked(agentApi.getRun).mockRejectedValueOnce(new Error("Refresh failed"));
    await store.startRun(input);
    await store.startRun(input);
    expect(post.mock.calls[0]![1].idempotencyKey).toBe(post.mock.calls[1]![1].idempotencyKey);
    expect(store.selectedSession?.messages).toHaveLength(1);
    expect(store.selectedSession?.runs).toHaveLength(1);
  });

  it("assigns a new logical request when the scope changes", async () => {
    const store = useAgentWorkspaceStore();
    store.selectedSession = session();
    const post = vi.spyOn(agentApi, "startRun").mockRejectedValue(new Error("Offline"));
    await store.startRun(input);
    await store.startRun({ ...input, freshness: { ...input.freshness, marketplace: "amazon.co.uk" } });
    expect(post.mock.calls[1]![1].idempotencyKey).not.toBe(post.mock.calls[0]![1].idempotencyKey);
  });

  it("prevents double submission while the first request is pending", async () => {
    const store = useAgentWorkspaceStore();
    store.selectedSession = session();
    let finish!: (value: AgentRun) => void;
    const post = vi.spyOn(agentApi, "startRun").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const first = store.startRun(input);
    await store.startRun(input);
    expect(post).toHaveBeenCalledTimes(1);
    finish(run);
    await first;
    expect(store.submitting).toBe(false);
  });
});
