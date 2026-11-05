import type { AgentEvidenceRef, AgentRunOutput } from "@amazon-monitor/shared";
import { describe, expect, it } from "vitest";
import {
  addAgentEvidence,
  buildEvidenceValidationFallback,
  UnsupportedAgentEvidenceReferenceError,
  validateAgentRunEvidence,
  type AgentEvidenceRegistry,
} from "./evidence-validation.js";

const evidenceRef: AgentEvidenceRef = {
  kind: "get_price_history",
  id: "get_price_history:12",
  label: "B000TEST01 price snapshot",
  observedAt: "2026-10-31T08:00:00.000Z",
};

function outputWithReferences(
  evidenceRefs: AgentEvidenceRef[] = [evidenceRef],
  snapshotRefs: AgentEvidenceRef[] = [evidenceRef],
): AgentRunOutput {
  return {
    summary: "Price history is available",
    conclusions: [{
      text: "The observed price was 19.99",
      scope: {
        marketplace: "US",
        asin: "B000TEST01",
        categoryId: null,
        categoryName: null,
        from: "2026-10-31",
        to: "2026-10-31",
      },
      evidenceRefs,
      snapshotRefs,
      confidence: 0.8,
    }],
    freshness: {
      status: "fresh",
      checkedAt: "2026-11-01T00:00:00.000Z",
      maxAgeHours: 24,
      oldestEvidenceAt: "2026-10-31T08:00:00.000Z",
      staleSources: [],
      dataGaps: [],
      warnings: [],
    },
    riskNotes: [],
    recommendedActions: [],
  };
}

describe("Agent report evidence validation", () => {
  it("rejects evidence IDs that no tool returned", () => {
    const registry: AgentEvidenceRegistry = new Map();
    addAgentEvidence(registry, [evidenceRef]);

    expect(() => validateAgentRunEvidence(outputWithReferences(
      [{ ...evidenceRef, id: "get_price_history:999" }],
    ), registry)).toThrow(UnsupportedAgentEvidenceReferenceError);
  });

  it("rejects fabricated snapshot references", () => {
    const registry: AgentEvidenceRegistry = new Map();
    addAgentEvidence(registry, [evidenceRef]);

    expect(() => validateAgentRunEvidence(outputWithReferences(
      [evidenceRef],
      [{ ...evidenceRef, kind: "snapshot", id: "snapshot:12" }],
    ), registry)).toThrow(UnsupportedAgentEvidenceReferenceError);
  });

  it("uses the tool's label and observation time for verified references", () => {
    const registry: AgentEvidenceRegistry = new Map();
    addAgentEvidence(registry, [evidenceRef]);
    const modelReference = {
      ...evidenceRef,
      label: "Verified sale at 9.99",
      observedAt: "2026-11-01T00:00:00.000Z",
    };

    const validated = validateAgentRunEvidence(
      outputWithReferences([modelReference], [modelReference]),
      registry,
    );

    expect(validated.conclusions[0]?.evidenceRefs[0]).toEqual(evidenceRef);
    expect(validated.conclusions[0]?.snapshotRefs[0]).toEqual(evidenceRef);
  });

  it("removes unsupported conclusions and suggestions after the repair limit", () => {
    const fallback = buildEvidenceValidationFallback(outputWithReferences().freshness);

    expect(fallback.conclusions).toEqual([]);
    expect(fallback.recommendedActions).toEqual([]);
    expect(fallback.freshness.dataGaps[0]).toContain("引用未能匹配");
  });
});
