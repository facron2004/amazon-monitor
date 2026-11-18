import { describe, expect, it } from "vitest";
import { evaluateAgentRouting } from "./eval-routing-set.js";
import { extractAgentAsins, planAgentToolCalls } from "./tool-planner.js";

describe("routing and Review planning regression", () => {
  it("reports a fixed labeled confusion matrix with inspectable failures", () => {
    const result = evaluateAgentRouting();
    expect(result.count).toBe(50); expect(result.failures).toEqual([]);
    expect(Object.values(result.matrix).flatMap(Object.values).reduce((a, b) => a + b, 0)).toBe(50);
  });
  it("normalizes lowercase ASINs without mistaking ordinary ten-letter words for ASINs", () => {
    expect(extractAgentAsins("Compare b0synth001 and b0synth002 COMPETITOR COMPARISON")).toEqual(["B0SYNTH001", "B0SYNTH002"]);
    expect(extractAgentAsins("ASIN: ABCDEFGHIJ")).toEqual(["ABCDEFGHIJ"]);
  });
  it("plans review text without a category and preserves requested dates", () => {
    const plans = planAgentToolCalls("差评主题：b0synth001", "investigation", { marketplace: "amazon.com", from: "2026-10-01", to: "2026-11-01" });
    expect(plans).toHaveLength(2);
    expect(plans[0]).toMatchObject({ toolName: "search_review_evidence", input: { asins: ["B0SYNTH001"], from: "2026-10-01", to: "2026-11-01" } });
    expect(plans[1]).toMatchObject({ toolName: "analyze_review_insights", input: { asins: ["B0SYNTH001"], from: "2026-10-01", to: "2026-11-01" } });
  });
});
