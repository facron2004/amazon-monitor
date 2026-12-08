import { describe, expect, it } from "vitest";
import { hasWeakBrandValue } from "./brand-quality.js";

describe("hasWeakBrandValue", () => {
  it("treats empty or generic descriptor brands as weak", () => {
    expect(hasWeakBrandValue(null, "Countertop Ice Maker")).toBe(true);
    expect(hasWeakBrandValue("Countertop", "Countertop Ice Maker")).toBe(true);
    expect(hasWeakBrandValue("Nugget Ice Maker", "Nugget Ice Maker Machine")).toBe(true);
  });

  it("keeps real brands even when the title contains generic ice-maker words", () => {
    expect(hasWeakBrandValue("EUHOMY", "EUHOMY Countertop Ice Maker")).toBe(false);
    expect(hasWeakBrandValue("Antarctic Star", "Nugget Countertop Ice Maker")).toBe(false);
    expect(hasWeakBrandValue("Silonn", "Silonn Nugget Ice Maker")).toBe(false);
  });

  it("treats generic, unbranded, unknown, and Amazon error/block strings as weak", () => {
    for (const weak of [
      "Generic",
      "Unbranded",
      "Unknown",
      "N/A",
      "No Brand",
      "Markenlos",
      "Ohne Marke",
      "Sans marque",
      "Générique",
      "Sin marca",
      "Senza marca",
      "ノーブランド",
      "不明",
      "Robot Check",
      "Amazon Sign-In",
      "Page Not Found",
      "Sorry! Something went wrong"
    ]) {
      expect(hasWeakBrandValue(weak, "Acme Product")).toBe(true);
    }
  });

  it("keeps non-ASCII real brands such as Japanese or German brand names", () => {
    expect(hasWeakBrandValue("アイリスオーヤマ", "アイリスオーヤマ 製氷機")).toBe(false);
    expect(hasWeakBrandValue("Müller", "Müller Eiswürfelbereiter")).toBe(false);
  });
});
