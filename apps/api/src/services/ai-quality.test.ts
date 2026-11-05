import type { AiRun } from "@amazon-monitor/shared";
import { describe, expect, it } from "vitest";
import { buildAiQuality } from "./ai-quality.js";

function run(id: number, model: string): AiRun {
  return {
    id, orgId: 1, agentType: "review_voc", inputContextJson: "{}", outputJson: null,
    output: null, model, status: "success", tokenUsage: null, errorMessage: null,
    createdAt: "2026-11-03T10:00:00.000Z", actionFeedback: [],
  };
}

describe("AI quality execution paths", () => {
  it("separates rule feedback from model feedback within the same agent domain and cohort", () => {
    const quality = buildAiQuality([
      run(1, "deterministic-review-voc-v3"), run(2, "test-model"),
      { ...run(3, "deterministic-review-voc-v3"), createdAt: "2026-01-01T00:00:00.000Z" },
    ], [
      { runId: 1, orgId: 1, userId: 1, actionIndex: 0, value: "up", updatedAt: "2026-11-03T11:00:00.000Z" },
      { runId: 2, orgId: 1, userId: 1, actionIndex: 0, value: "down", updatedAt: "2026-11-03T11:00:00.000Z" },
    ], [], {
      windowDays: 7, rangeStart: "2026-10-28", rangeEnd: "2026-11-04", generatedAt: "2026-11-04T00:00:00.000Z",
    });
    expect(quality.totals).toMatchObject({ runCount: 2, positiveFeedbackRate: 50 });
    expect(quality.executionPaths).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "deterministic", runCount: 1, positiveFeedbackRate: 100 }),
      expect.objectContaining({ path: "llm", runCount: 1, positiveFeedbackRate: 0 }),
    ]));
  });
});
