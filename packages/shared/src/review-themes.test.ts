import { describe, expect, it } from "vitest";
import { buildReviewThemes, compareReviewThemes, matchesReviewTheme, reviewThemeKeysFor } from "./review-themes.js";

const sample = (title: string, body: string, rating = 2) => ({ title, body, rating });

describe("buildReviewThemes", () => {
  it("counts English complaint themes and keeps negative ratings separate", () => {
    const themes = buildReviewThemes([
      sample("Leaks water everywhere", "It started leaking after a week.", 1),
      sample("Loud", "Much louder than expected, leaks a bit too.", 2),
      sample("Works fine", "Great little machine, no noise at all.", 5)
    ]);

    expect(themes).toContainEqual({ key: "leak", label: "漏水", count: 2, negativeCount: 2 });
    expect(themes).toContainEqual({ key: "noise", label: "噪音", count: 2, negativeCount: 1 });
  });

  it("understands Chinese review text", () => {
    const themes = buildReviewThemes(
      [
        sample("漏水", "用了两周开始漏水，声音也大", 1),
        sample("还不错", "出冰挺快的，就是机器有点大", 4)
      ],
      { limit: 10 }
    );

    expect(themes.find((theme) => theme.key === "leak")).toMatchObject({ count: 1, negativeCount: 1 });
    expect(themes.find((theme) => theme.key === "noise")).toMatchObject({ count: 1, negativeCount: 1 });
    expect(themes.find((theme) => theme.key === "size")).toMatchObject({ count: 1, negativeCount: 0 });
  });

  it("sorts by mentions then negative mentions and respects the limit", () => {
    const themes = buildReviewThemes(
      [
        sample("Broke", "It broke and also leaks", 1),
        sample("Leaks", "Leaking", 1),
        sample("Support", "Customer service never answered", 2)
      ],
      { limit: 2 }
    );

    expect(themes).toHaveLength(2);
    expect(themes[0]).toMatchObject({ key: "leak", count: 2 });
    expect(themes[1].count).toBe(1);
  });

  it("returns an empty list when nothing matches", () => {
    expect(buildReviewThemes([])).toEqual([]);
    expect(buildReviewThemes([sample("", "", 5)])).toEqual([]);
    expect(buildReviewThemes([sample("Nice", "Perfect for the price", 5)])).toEqual([]);
  });
});

describe("per-review theme matching", () => {
  it("lists every theme a review mentions", () => {
    expect(reviewThemeKeysFor(sample("Leaks and loud", "Broke after a week", 1))).toEqual([
      "leak",
      "noise",
      "durability"
    ]);
    expect(reviewThemeKeysFor(sample("Nice", "Works well", 5))).toEqual([]);
  });

  it("filters by theme key and keeps everything when no theme is selected", () => {
    const leaking = sample("Leaks", "Water everywhere", 1);
    const noisy = sample("Loud", "Very noisy compressor", 2);
    expect(matchesReviewTheme(leaking, null)).toBe(true);
    expect(matchesReviewTheme(leaking, "leak")).toBe(true);
    expect(matchesReviewTheme(noisy, "leak")).toBe(false);
  });

  it("counts bilingual synonyms once and keeps English word boundaries", () => {
    const mixed = sample("LEAKING and LOUD", "漏水，声音也大。Still leaks and stays noisy.", 1);
    const unrelated = sample("Leakage and loudness", "Resupport and unleaked are different words.");

    expect(reviewThemeKeysFor(mixed)).toEqual(["leak", "noise"]);
    expect(buildReviewThemes([mixed, unrelated])).toEqual([
      { key: "leak", label: "漏水", count: 1, negativeCount: 1 },
      { key: "noise", label: "噪音", count: 1, negativeCount: 1 }
    ]);
    expect(matchesReviewTheme(mixed, "noise")).toBe(true);
    expect(matchesReviewTheme(mixed, "unknown")).toBe(false);
    expect(matchesReviewTheme(unrelated, "leak")).toBe(false);
  });
});

describe("compareReviewThemes", () => {
  const theme = (key: string, label: string, count: number, negativeCount = count) => ({
    key,
    label,
    count,
    negativeCount
  });

  it("reports themes the competitor's reviewers mention more", () => {
    const result = compareReviewThemes(
      [theme("leak", "漏水", 1), theme("noise", "噪音", 4)],
      [theme("leak", "漏水", 5), theme("noise", "噪音", 1), theme("durability", "故障/耐用性", 2)]
    );
    expect(result.gaps.map((item) => item.theme)).toEqual(["leak", "durability"]);
    expect(result.gaps[0]).toMatchObject({ ownCount: 1, competitorCount: 5 });
    expect(result.advantages.map((item) => item.theme)).toEqual(["noise"]);
  });

  it("ignores differences backed by a single mention", () => {
    const result = compareReviewThemes([theme("leak", "漏水", 0)], [theme("leak", "漏水", 1)]);
    expect(result.gaps).toEqual([]);
    expect(result.advantages).toEqual([]);
  });

  it("respects the limit and sorts by difference", () => {
    const result = compareReviewThemes(
      [],
      [theme("leak", "漏水", 3), theme("noise", "噪音", 9), theme("size", "尺寸/容量", 5)],
      { limit: 2 }
    );
    expect(result.gaps.map((item) => item.theme)).toEqual(["noise", "size"]);
  });
});
