import { describe, expect, it } from "vitest";
import { agentFactCases, evaluateAgentFactCase, runAgentFactEvaluation } from "./eval-fact-set.js";

describe("annotated report fact regressions", () => {
  it.each(agentFactCases)("$id", (sample) => {
    const { verification } = evaluateAgentFactCase(sample);
    expect(verification.valid).toBe(sample.expectedValid);
    if (sample.expectedIssue) {
      expect(verification.issues).toContainEqual(expect.objectContaining({ code: sample.expectedIssue }));
    }
    if (!sample.expectedValid) expect(verification.output.recommendedActions).toEqual([]);
  });

  it("compares both checkers on the same labeled fixtures without claiming model performance", () => {
    const report = runAgentFactEvaluation();
    expect(report.sampleCount).toBe(30);
    expect(new Set(report.samples.map((sample) => sample.id)).size).toBe(30);
    expect(report.environment).toBe("synthetic_fixture");
    expect(report.realModelCalls).toBe(0);
    expect(report.baseline.acceptanceAccuracy).toBeLessThan(1);
    expect(report.improved.acceptanceAccuracy).toBe(1);
  });
});
