import { describe, expect, it } from "vitest";
import { computeBrandConcentration } from "./brand-concentration.js";

const item = (brand: string | null, rank: number) => ({ brand, rank });

describe("computeBrandConcentration", () => {
  it("computes CR3 per limit and skips items outside the range", () => {
    const items = [
      item("Acme", 1), item("Acme", 2), item("Acme", 3), item("Breeze", 4), item("Breeze", 5), item("Coral", 6),
      item("Acme", 25), item(null, 26)
    ];
    const points = computeBrandConcentration(items, [5, 20]);
    expect(points[0]).toEqual({ limit: 5, cr3: 100, brandCount: 2 });
    expect(points[1]).toEqual({ limit: 20, cr3: 100, brandCount: 3 });
  });

  it("handles fragmentation and empty lists", () => {
    const items = Array.from({ length: 10 }, (_, index) => item(`Brand${index}`, index + 1));
    expect(computeBrandConcentration(items, [10])[0]).toEqual({ limit: 10, cr3: 30, brandCount: 10 });
    expect(computeBrandConcentration([], [20])[0]).toEqual({ limit: 20, cr3: null, brandCount: 0 });
  });
});
