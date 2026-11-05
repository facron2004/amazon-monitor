import { describe, expect, it } from "vitest";
import { parseCodexTokenUsage } from "./codex-token-usage.js";
const notification = { threadId: "thread-1", turnId: "turn-1", tokenUsage: {
  total: { inputTokens: 100, cachedInputTokens: 20, outputTokens: 30, reasoningOutputTokens: 10, totalTokens: 130 },
  last: { inputTokens: 5, cachedInputTokens: 0, outputTokens: 3, reasoningOutputTokens: 0, totalTokens: 8 },
} };
describe("bundled Codex token protocol", () => {
  it("reads cumulative total rather than adding last and reasoning output again", () => {
    expect(parseCodexTokenUsage(notification, "thread-1", "turn-1")).toEqual({ inputTokens: 100, cachedInputTokens: 20, outputTokens: 30, totalTokens: 130, requests: null, complete: false });
  });
  it("rejects unrelated turns, malformed totals and impossible cache counters", () => {
    expect(parseCodexTokenUsage(notification, "other", "turn-1")).toBeNull();
    expect(parseCodexTokenUsage(notification, "thread-1", "other")).toBeNull();
    expect(parseCodexTokenUsage({ ...notification, tokenUsage: { total: { ...notification.tokenUsage.total, cachedInputTokens: 101 } } }, "thread-1", "turn-1")).toBeNull();
    expect(parseCodexTokenUsage({ ...notification, tokenUsage: null }, "thread-1", "turn-1")).toBeNull();
  });
});
