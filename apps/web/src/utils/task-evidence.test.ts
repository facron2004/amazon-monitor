import { describe, expect, it } from "vitest";
import { taskEvidenceRows } from "./task-evidence";

describe("task evidence", () => {
  it("joins before/after metrics by label and unit without hiding missing values", () => {
    expect(taskEvidenceRows({
      resultBeforeJson: JSON.stringify([{ label: "ACOS", value: "0.25", unit: null }, { label: "排名", value: "18", unit: "名" }]),
      resultAfterJson: JSON.stringify([{ label: "ACOS", value: "0.18", unit: null }, { label: "订单", value: "30", unit: "单" }])
    })).toEqual([
      { label: "ACOS", before: "0.25", after: "0.18", unit: null },
      { label: "排名", before: "18", after: null, unit: "名" },
      { label: "订单", before: null, after: "30", unit: "单" }
    ]);
  });

  it("returns no fabricated rows for absent or invalid snapshots", () => {
    expect(taskEvidenceRows(null)).toEqual([]);
    expect(taskEvidenceRows({ resultBeforeJson: "not-json", resultAfterJson: null })).toEqual([]);
  });
});
