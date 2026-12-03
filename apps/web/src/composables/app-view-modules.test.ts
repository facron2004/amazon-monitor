import { describe, expect, it, vi } from "vitest";
import { createAppViewPreloader } from "./app-view-modules";

describe("createAppViewPreloader", () => {
  it("reuses the in-flight import for the same tab", () => {
    const loader = vi.fn(() => new Promise(() => undefined));
    const preload = createAppViewPreloader({ overview: loader });

    const first = preload("overview");
    const second = preload("overview");

    expect(second).toBe(first);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("keeps the resolved module for later visits", async () => {
    const loader = vi.fn(async () => ({ default: { name: "Probe" } }));
    const preload = createAppViewPreloader({ overview: loader });

    await expect(preload("overview")).resolves.toMatchObject({ default: { name: "Probe" } });
    await preload("overview");

    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("does not memoise a failure so the next visit can retry", async () => {
    const loader = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch dynamically imported module"))
      .mockResolvedValueOnce({ default: { name: "Probe" } });
    const preload = createAppViewPreloader({ overview: loader });

    await expect(preload("overview")).rejects.toBeInstanceOf(TypeError);
    await expect(preload("overview")).resolves.toMatchObject({ default: { name: "Probe" } });

    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("loads each tab independently", async () => {
    const overview = vi.fn(async () => ({ default: { name: "Overview" } }));
    const ads = vi.fn(async () => ({ default: { name: "Ads" } }));
    const preload = createAppViewPreloader({ overview, ads });

    await preload("overview");
    await preload("ads");

    expect(overview).toHaveBeenCalledTimes(1);
    expect(ads).toHaveBeenCalledTimes(1);
  });
});
