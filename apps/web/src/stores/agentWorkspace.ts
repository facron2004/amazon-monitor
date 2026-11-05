import { computed, ref } from "vue";
import { defineStore } from "pinia";
import type { ActionProposal, AgentRun, AgentSession, AgentRuntimeQuality, AgentEvidenceRecord, AgentEvidenceRef } from "@amazon-monitor/shared";
import { agentApi, type AgentSessionDetail, type StartAgentRunInput } from "../api-agent";

export const useAgentWorkspaceStore = defineStore("agentWorkspace", () => {
  const sessions = ref<AgentSession[]>([]);
  const selectedSession = ref<AgentSessionDetail | null>(null);
  const activeRun = ref<Awaited<ReturnType<typeof agentApi.getRun>> | null>(null);
  const actions = ref<ActionProposal[]>([]);
  const loading = ref(false);
  const submitting = ref(false);
  const actionLoadingId = ref<number | null>(null);
  const error = ref<string | null>(null);
  const selectedEvidence = ref<AgentEvidenceRecord | null>(null);
  const evidenceLoading = ref(false);
  const evidenceError = ref<string | null>(null);
  let evidenceRequest = 0;
  const quality = ref<AgentRuntimeQuality | null>(null);
  const qualityDays = ref<7 | 30 | 90>(30);
  const qualityLoading = ref(false);
  const qualityError = ref<string | null>(null);
  let qualityRequest = 0;
  let unsubscribe: (() => void) | null = null;
  let pendingRequest: { sessionId: number; signature: string; key: string } | null = null;

  const selectedSessionId = computed(() => selectedSession.value?.id ?? null);

  async function fetchWorkspace(): Promise<void> {
    void refreshQuality();
    loading.value = true;
    error.value = null;
    try {
      sessions.value = await agentApi.listSessions();
      actions.value = await agentApi.listActions();
      const id = selectedSessionId.value ?? sessions.value[0]?.id;
      if (id) await selectSession(id);
    } catch (cause) {
      error.value = (cause as Error).message;
    } finally {
      loading.value = false;
    }
  }

  async function refreshQuality(): Promise<void> {
    const requestId = ++qualityRequest;
    qualityLoading.value = true;
    qualityError.value = null;
    try {
      const result = await agentApi.getQuality(qualityDays.value);
      if (requestId === qualityRequest) quality.value = result;
    } catch (cause) {
      if (requestId === qualityRequest) qualityError.value = (cause as Error).message;
    } finally {
      if (requestId === qualityRequest) qualityLoading.value = false;
    }
  }

  async function createSession(title = "新的运营对话"): Promise<void> {
    const session = await agentApi.createSession(title);
    sessions.value = [session, ...sessions.value];
    await selectSession(session.id);
  }

  async function selectSession(id: number): Promise<void> {
    closeEvidence();
    unsubscribe?.();
    unsubscribe = null;
    selectedSession.value = await agentApi.getSession(id);
    activeRun.value = null;
    const latest = selectedSession.value.runs[0];
    if (latest) await watchRun(latest);
  }

  async function startRun(input: StartAgentRunInput): Promise<void> {
    if (submitting.value) return;
    submitting.value = true;
    closeEvidence();
    error.value = null;
    try {
      if (!selectedSession.value) await createSession();
      if (!selectedSession.value) return;
      const session = selectedSession.value;
      const signature = JSON.stringify(input);
      if (!pendingRequest || pendingRequest.sessionId !== session.id || pendingRequest.signature !== signature) {
        pendingRequest = { sessionId: session.id, signature, key: input.idempotencyKey ?? crypto.randomUUID() };
      }
      const run = await agentApi.startRun(session.id, { ...input, idempotencyKey: pendingRequest.key });
      if (!session.messages.some((message) => message.role === "user" && message.runId === run.id)) session.messages.push({
        id: -Date.now(),
        sessionId: session.id,
        runId: run.id,
        role: "user",
        content: input.input,
        createdAt: new Date().toISOString(),
      });
      if (!session.runs.some((item) => item.id === run.id)) session.runs.unshift(run);
      await watchRun(run);
      pendingRequest = null;
    } catch (cause) {
      error.value = (cause as Error).message;
    } finally {
      submitting.value = false;
    }
  }

  function closeEvidence(): void {
    evidenceRequest += 1;
    selectedEvidence.value = null;
    evidenceError.value = null;
    evidenceLoading.value = false;
  }

  async function openEvidence(reference: AgentEvidenceRef): Promise<void> {
    const runId = activeRun.value?.id;
    if (!runId) return;
    const requestId = ++evidenceRequest;
    selectedEvidence.value = null;
    evidenceError.value = null;
    evidenceLoading.value = true;
    try {
      const record = await agentApi.getEvidence(runId, { kind: reference.kind, id: reference.id });
      if (requestId === evidenceRequest && activeRun.value?.id === runId) selectedEvidence.value = record;
    } catch (cause) {
      if (requestId === evidenceRequest && activeRun.value?.id === runId) evidenceError.value = (cause as Error).message;
    } finally {
      if (requestId === evidenceRequest) evidenceLoading.value = false;
    }
  }

  async function watchRun(run: AgentRun): Promise<void> {
    unsubscribe?.();
    await refreshRun(run.id);
    if (!isTerminal(activeRun.value?.status)) {
      unsubscribe = agentApi.subscribeRun(run.id, () => void refreshRun(run.id));
    }
  }

  async function refreshRun(id: number): Promise<void> {
    activeRun.value = await agentApi.getRun(id);
    if (activeRun.value && isTerminal(activeRun.value.status)) {
      void refreshQuality();
      unsubscribe?.();
      unsubscribe = null;
      actions.value = await agentApi.listActions();
      if (selectedSession.value) {
        selectedSession.value = await agentApi.getSession(selectedSession.value.id);
      }
    }
  }

  async function approve(proposal: ActionProposal): Promise<void> {
    await act(proposal.id, async () => {
      await agentApi.approveAction(proposal.id, proposal.expectedVersion);
    });
  }
  async function reject(proposal: ActionProposal, reason?: string): Promise<void> {
    await act(proposal.id, async () => {
      await agentApi.rejectAction(proposal.id, proposal.expectedVersion, reason);
    });
  }
  async function modify(proposal: ActionProposal, title: string): Promise<void> {
    await act(proposal.id, async () => {
      await agentApi.modifyAction(
        proposal.id,
        proposal.expectedVersion,
        title,
        proposal.payload,
      );
    });
  }
  async function execute(proposal: ActionProposal, confirmL3: boolean): Promise<void> {
    await act(proposal.id, async () => {
      await agentApi.executeAction(proposal.id, confirmL3);
    });
  }

  async function act(id: number, work: () => Promise<void>): Promise<void> {
    actionLoadingId.value = id;
    error.value = null;
    try {
      await work();
      void refreshQuality();
      actions.value = await agentApi.listActions();
      if (activeRun.value) await refreshRun(activeRun.value.id);
    } catch (cause) {
      error.value = (cause as Error).message;
    } finally {
      actionLoadingId.value = null;
    }
  }

  return {
    sessions,
    selectedSession,
    selectedSessionId,
    activeRun,
    actions,
    loading,
    submitting,
    actionLoadingId,
    error,
    quality, qualityDays, qualityLoading, qualityError, refreshQuality,
    selectedEvidence, evidenceLoading, evidenceError, openEvidence, closeEvidence,
    fetchWorkspace,
    createSession,
    selectSession,
    startRun,
    approve,
    reject,
    modify,
    execute,
  };
});

function isTerminal(status: AgentRun["status"] | undefined): boolean {
  return status === undefined || [
    "completed", "failed", "cancelled", "waiting_approval",
  ].includes(status);
}
