import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn();

vi.mock("./api-base", () => ({
  request: (...args: unknown[]) => request(...args),
  setOptional: (params: URLSearchParams, key: string, value: string | number | undefined | null) => {
    if (value !== undefined && value !== null && value !== "") params.set(key, String(value));
  }
}));

describe("reviewVocApi.collect", () => {
  beforeEach(() => {
    request.mockReset();
    request.mockResolvedValue([]);
  });

  it("posts a review_voc collector run without touching the collect client", async () => {
    const { reviewVocApi } = await import("./api-review-voc");

    await reviewVocApi.collect({ targetId: 12, date: "2026-11-19", forceRefresh: true });

    expect(request).toHaveBeenCalledWith("/collectors/run", {
      method: "POST",
      body: JSON.stringify({
        taskType: "review_voc",
        targetId: 12,
        date: "2026-11-19",
        forceRefresh: true
      })
    });
  });
});
