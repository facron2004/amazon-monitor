import { describe, expect, it } from "vitest";
import type { KeywordMonitor } from "@amazon-monitor/shared";
import { sortKeywordsByPriority } from "./keyword-priority.js";

function keyword(id: number, priority: KeywordMonitor["priority"]): Pick<KeywordMonitor, "id" | "priority"> {
  return { id, priority };
}

describe("keyword collection priority", () => {
  it("collects S words before A/B/C while keeping id order inside a tier", () => {
    const sorted = sortKeywordsByPriority([keyword(1, "C"), keyword(2, "S"), keyword(3, "B"), keyword(4, "S"), keyword(5, "A")]);
    expect(sorted.map((item) => item.id)).toEqual([2, 4, 5, 3, 1]);
  });

  it("does not mutate the store order", () => {
    const input = [keyword(1, "B"), keyword(2, "S")];
    sortKeywordsByPriority(input);
    expect(input.map((item) => item.id)).toEqual([1, 2]);
  });
});
