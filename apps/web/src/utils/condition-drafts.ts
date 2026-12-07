import type { AlertRuleCondition } from "@amazon-monitor/shared";

/**
 * Editable draft row for the rule condition editor.
 *
 * `id` exists only so `v-for` has a stable key. Using the array index as the key
 * made Vue reuse the row instances of the rows *after* the removed one, so
 * removing a middle condition shifted every following row's `ElInput`/`ElSelect`
 * onto another condition's data (and kept focus/dropdown state on the wrong row).
 */
export interface ConditionDraft {
  id: number;
  metric: string;
  operator: AlertRuleCondition["operator"];
  value: string;
  unit: string;
}

export type ConditionDraftFields = Omit<ConditionDraft, "id">;

let draftIdSeed = 0;

/** Build a draft row with a process-unique id (monotonic, never reused). */
export function createConditionDraft(fields: ConditionDraftFields): ConditionDraft {
  draftIdSeed += 1;
  return { id: draftIdSeed, ...fields };
}

export function conditionDraftFromCondition(condition: AlertRuleCondition): ConditionDraft {
  return createConditionDraft({
    metric: condition.metric,
    operator: condition.operator,
    value: String(condition.value),
    unit: condition.unit ?? ""
  });
}

export function removeConditionDraft(drafts: ConditionDraft[], index: number): ConditionDraft[] {
  return drafts.filter((_, position) => position !== index);
}
