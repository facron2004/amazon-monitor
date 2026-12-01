import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCompetitorReviewSamples } from "./useCompetitorReviewSamples";

const reviewSamplesMock = vi.fn();

vi.mock("../api-competitors", () => ({
  competitorApi: {
    reviewSamples: (...args: unknown[]) => reviewSamplesMock(...args)
  }
}));

function sample(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    orgId: 1,
    marketplace: "amazon.com",
    asin: "B0REVIEW01",
    snapshotDate: "2026-12-01",
    reviewDate: "2026-11-28",
    externalReviewId: null,
    rating: 2,
    title: "Leaks",
    body: "Leaks after a week",
    reviewerName: "Alex",
    variant: null,
    verifiedPurchase: true,
    helpfulVotes: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...overrides
  };
}

describe("useCompetitorReviewSamples", () => {
  beforeEach(() => {
    reviewSamplesMock.mockReset();
  });

  it("loads samples and filters the negative ones", async () => {
    reviewSamplesMock.mockResolvedValue({
      asin: "B0REVIEW01",
      marketplace: "amazon.com",
      limit: 20,
      offset: 0,
      samples: [sample(), sample({ id: 2, rating: 5, title: "Great" })],
      themes: [{ key: "leak", label: "漏水", count: 1, negativeCount: 1 }],
      ownThemes: [{ key: "noise", label: "噪音", count: 2, negativeCount: 1 }],
      ownReviewCount: 6
    });
    const state = useCompetitorReviewSamples();

    await state.load("B0REVIEW01");

    expect(reviewSamplesMock).toHaveBeenCalledWith("B0REVIEW01", { limit: 20 });
    expect(state.samples.value).toHaveLength(2);
    expect(state.negativeCount.value).toBe(1);
    expect(state.visibleSamples.value).toHaveLength(2);
    expect(state.ownThemes.value).toEqual([{ key: "noise", label: "噪音", count: 2, negativeCount: 1 }]);
    expect(state.ownReviewCount.value).toBe(6);
    expect(state.themeComparison.value.advantages.map((item) => item.theme)).toEqual(["noise"]);

    state.showNegativeOnly.value = true;
    expect(state.visibleSamples.value.map((item) => item.title)).toEqual(["Leaks"]);
  });

  it("filters by theme and resets the filter when the selection changes", async () => {
    reviewSamplesMock.mockResolvedValue({
      asin: "B0REVIEW01",
      marketplace: "amazon.com",
      limit: 20,
      offset: 0,
      samples: [
        sample({ id: 1, title: "Leaks", body: "Water on the floor", rating: 1 }),
        sample({ id: 2, title: "Loud", body: "Very noisy", rating: 2 }),
        sample({ id: 3, title: "Broke", body: "Stopped working", rating: 1 })
      ]
    });
    const state = useCompetitorReviewSamples();
    await state.load("B0REVIEW01");

    expect(state.reviewThemes.value.map((theme) => theme.key)).toEqual(expect.arrayContaining(["leak", "noise", "durability"]));
    state.toggleTheme("leak");
    expect(state.selectedThemeKey.value).toBe("leak");
    expect(state.visibleSamples.value.map((item) => item.title)).toEqual(["Leaks"]);

    state.toggleTheme("leak");
    expect(state.selectedThemeKey.value).toBeNull();
    expect(state.visibleSamples.value).toHaveLength(3);

    state.toggleTheme("noise");
    await state.load("B0OTHER01");
    expect(state.selectedThemeKey.value).toBeNull();
  });

  it("clears state when no competitor is selected and reports failures", async () => {
    const state = useCompetitorReviewSamples();
    reviewSamplesMock.mockRejectedValue(new Error("boom"));

    await state.load("B0REVIEW01");
    expect(state.samples.value).toEqual([]);
    expect(state.error.value).toBe("boom");

    reviewSamplesMock.mockResolvedValue({ asin: "B0REVIEW01", marketplace: "amazon.com", limit: 20, offset: 0, samples: [sample()] });
    await state.load("B0REVIEW01");
    expect(state.error.value).toBe("");

    await state.load(null);
    expect(state.samples.value).toEqual([]);
    expect(state.showNegativeOnly.value).toBe(false);
  });
});
