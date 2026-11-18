import { describe, expect, it } from "vitest";
import { agentToolNames } from "@amazon-monitor/shared";
import { agentToolInputSchemas, parseAgentToolInput } from "./tool-schemas.js";

describe("agent tool schemas", () => {
  it("registers all approved read-only tools including review retrieval and VOC insights", () => {
    expect(Object.keys(agentToolInputSchemas).sort()).toEqual([...agentToolNames].sort());
    expect(parseAgentToolInput("analyze_review_insights", {
      marketplace: "amazon.com",
      asins: ["B000TEST01"],
      from: "2026-10-25",
      to: "2026-10-31",
      maxRating: 3,
    })).toMatchObject({ marketplace: "amazon.com", asins: ["B000TEST01"], maxRating: 3 });
  });

  it("does not allow model-supplied organization context or unbounded ranges", () => {
    expect(() => parseAgentToolInput("get_asin_history", {
      asin: "B000TEST01",
      orgId: 99,
    })).toThrow();
    expect(() => parseAgentToolInput("get_category_snapshot", {
      categoryId: 1,
      from: "2026-01-01",
      to: "2026-07-29",
    })).toThrow(/90 days/);
  });

  it("requires marketplace and category scope for ASIN history and peer comparison", () => {
    expect(() => parseAgentToolInput("get_price_history", {
      asin: "B000TEST01",
      categoryId: 1,
    })).toThrow();
    expect(() => parseAgentToolInput("compare_asins", {
      asins: ["B000TEST01", "B000TEST02"],
      marketplace: "amazon.com",
    })).toThrow();
    expect(parseAgentToolInput("compare_asins", {
      asins: ["B000TEST01", "B000TEST02"],
      categoryId: 1,
      marketplace: "amazon.com",
    })).toMatchObject({ categoryId: 1, marketplace: "amazon.com" });
  });
});
