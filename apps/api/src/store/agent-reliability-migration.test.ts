import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { createStore, initSchema } from "../store.js";

describe("Agent reliability additive migration", () => {
  it("upgrades existing runs and proposals without losing history and keeps modified evidence separate", () => {
    const db = new DatabaseSync(":memory:");
    try {
      initSchema(db);
      const store = createStore(db);
      const user = store.listUsers()[0]!;
      const session = store.createAgentSession({ orgId: user.orgId, userId: user.id, title: "Legacy" });
      const run = store.createAgentRun({
        sessionId: session.id, orgId: user.orgId, userId: user.id, taskType: "query",
        input: "Historical request", model: "test-model", fallbackModel: "test-fallback",
      });
      const proposal = store.createActionProposal({
        runId: run.id, orgId: user.orgId, actionType: "export_report", title: "Historical proposal",
        payload: { format: "md" }, riskLevel: "L3", idempotencyKey: "legacy-proposal",
      });
      db.exec(`
        DROP INDEX idx_agent_runs_request_key;
        ALTER TABLE agent_runs DROP COLUMN idempotency_key;
        ALTER TABLE agent_runs DROP COLUMN request_fingerprint;
        ALTER TABLE action_proposals DROP COLUMN evidence_refs_json;
      `);
      initSchema(db);
      initSchema(db);
      expect(store.getAgentRun(run.id, user.orgId)).toMatchObject({ input: "Historical request", idempotencyKey: null });
      expect(store.getActionProposal(proposal.id, user.orgId)).toMatchObject({ title: "Historical proposal", evidenceRefs: [] });

      const evidenceRefs = [{ kind: "category_snapshot", id: "ev1:category:1", label: "Source", observedAt: "2026-11-04" }];
      const bound = store.createActionProposal({
        runId: run.id, orgId: user.orgId, actionType: "export_report", title: "Verified report",
        payload: { format: "md" }, evidenceRefs, riskLevel: "L3", idempotencyKey: "bound-proposal",
      });
      expect(bound.evidenceRefs).toEqual(evidenceRefs);
      const modified = store.modifyActionProposal(bound.id, user.orgId, bound.expectedVersion, {
        userId: user.id, title: "Human edited report", payload: { format: "json" },
      });
      expect(modified?.previous.evidenceRefs).toEqual(evidenceRefs);
      expect(modified?.replacement.evidenceRefs).toEqual([]);
      expect(modified?.replacement.supersedesProposalId).toBe(bound.id);
      const direct = store.createActionProposal({
        runId: run.id, orgId: user.orgId, actionType: "export_report", title: "Direct update",
        payload: { format: "md" }, evidenceRefs, riskLevel: "L3", idempotencyKey: "direct-update",
      });
      const statusUpdate = store.updateActionProposal(direct.id, user.orgId, direct.expectedVersion, { status: "pending" });
      expect(statusUpdate?.evidenceRefs).toEqual(evidenceRefs);
      const contentUpdate = store.updateActionProposal(direct.id, user.orgId, statusUpdate!.expectedVersion, { payload: { format: "json" } });
      expect(contentUpdate?.evidenceRefs).toEqual([]);
    } finally {
      db.close();
    }
  });
});
