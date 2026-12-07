import { describe, expect, it } from "vitest";
import {
  conditionDraftFromCondition,
  createConditionDraft,
  removeConditionDraft,
  type ConditionDraft
} from "./condition-drafts";

describe("condition drafts", () => {
  it("keeps the surviving rows' ids stable when a middle row is removed", () => {
    const drafts = [
      createConditionDraft({ metric: "priceDropRate", operator: ">=", value: "0.2", unit: "" }),
      createConditionDraft({ metric: "reviewGrowth", operator: ">=", value: "10", unit: "条" }),
      createConditionDraft({ metric: "bsrChange", operator: "<=", value: "-5", unit: "" })
    ];
    const idsBefore = drafts.map((draft) => draft.id);

    const remaining = removeConditionDraft(drafts, 1);

    expect(remaining.map((draft) => draft.metric)).toEqual(["priceDropRate", "bsrChange"]);
    // Same objects, same ids: Vue patches the two surviving rows instead of
    // reusing the removed row's instances for the next condition's inputs.
    expect(remaining.map((draft) => draft.id)).toEqual([idsBefore[0], idsBefore[2]]);
  });

  it("never reuses an id, so a re-added row is a new key rather than the removed one", () => {
    const removed = createConditionDraft({ metric: "a", operator: ">=", value: "1", unit: "" });
    const readded = createConditionDraft({ metric: "a", operator: ">=", value: "1", unit: "" });
    expect(readded.id).not.toBe(removed.id);
  });

  it("round-trips a persisted condition into an editable draft", () => {
    const draft = conditionDraftFromCondition({ metric: "price", operator: "<=", value: 99.5, unit: null });
    expect(draft).toMatchObject({ metric: "price", operator: "<=", value: "99.5", unit: "" });
    expect(typeof draft.value).toBe("string");
    expect(draft.id).toBeGreaterThan(0);
  });

  it("removing an out-of-range index leaves the list untouched", () => {
    const drafts: ConditionDraft[] = [
      createConditionDraft({ metric: "price", operator: "<=", value: "1", unit: "" })
    ];
    expect(removeConditionDraft(drafts, 5)).toEqual(drafts);
  });
});
