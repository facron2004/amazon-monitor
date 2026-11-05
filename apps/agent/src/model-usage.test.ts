import { describe, expect, it } from "vitest";
import { collectSdkModelUsage } from "./model-usage.js";

const response = { usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120, inputTokensDetails: [{ cached_tokens: 40 }] } };
describe("SDK usage collection", () => {
  it("sums completed responses and treats cached tokens as a subset of input", () => {
    expect(collectSdkModelUsage([response, response], true)).toEqual({ inputTokens: 200, outputTokens: 40, totalTokens: 240, cachedInputTokens: 80, requests: 2, complete: true });
  });
  it("keeps unreported usage unknown instead of using SDK default zero counters", () => {
    const unknown = { usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, inputTokensDetails: [] }, providerData: { usage: null } };
    expect(collectSdkModelUsage([unknown], true)).toBeNull();
    expect(collectSdkModelUsage([response, unknown], true)?.complete).toBe(false);
  });
  it("preserves unknown cache usage and failed-stream incompleteness", () => {
    expect(collectSdkModelUsage([{ usage: { ...response.usage, inputTokensDetails: [] } }], false))
      .toMatchObject({ cachedInputTokens: null, complete: false });
  });
});
