import { describe, expect, it } from "vitest";
import { loadAgentRuntimeConfig } from "./config.js";

describe("loadAgentRuntimeConfig", () => {
  it("requires finite nonnegative explicit model prices and leaves unknown models unpriced", () => {
    const price = { inputUsdPerMillion: 2, cachedInputUsdPerMillion: 1, outputUsdPerMillion: 10 };
    expect(loadAgentRuntimeConfig({ AGENT_MODEL_PRICING_JSON: JSON.stringify({ "synthetic-price-example": price }) }).modelPricing)
      .toMatchObject({ "synthetic-price-example": price });
    expect(() => loadAgentRuntimeConfig({ AGENT_MODEL_PRICING_JSON: JSON.stringify({ invalid: { ...price, outputUsdPerMillion: -1 } }) })).toThrow(/pricing/);
    expect(() => loadAgentRuntimeConfig({ AGENT_MODEL_PRICING_JSON: "[]" })).toThrow(/object/);
  });
  it("uses the approved models, medium reasoning, and a ten-turn ceiling", () => {
    expect(loadAgentRuntimeConfig({})).toEqual({
      enabled: false,
      primaryModel: "gpt-5.6-sol",
      fallbackModel: "gpt-5.6-terra",
      reasoningEffort: "medium",
      maxTurns: 10,
      maxRunDurationMs: 600_000,
      tracingDisabled: true,
    });
    expect(loadAgentRuntimeConfig({
      AGENT_SDK_ENABLED: "true",
      AGENT_MAX_TURNS: "99",
    })).toMatchObject({ enabled: true, maxTurns: 10 });
  });

  it.each([
    [undefined, 600_000], ["NaN", 600_000], ["500", 1_000], ["120000", 120_000], ["9999999", 1_800_000],
  ])("bounds the whole-run deadline for %s", (value, expected) => {
    expect(loadAgentRuntimeConfig({ AGENT_RUN_TIMEOUT_MS: value }).maxRunDurationMs).toBe(expected);
  });
});
