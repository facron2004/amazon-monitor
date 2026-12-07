import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearRequestCache } from "./api-base";
import { profitApi, type ProfitSettingResponse } from "./api-profit";
import { productApi, type CreateProductPayload } from "./api-products";

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "Content-Type": "application/json" }
  });
}

/**
 * `request()` keeps every GET response for 8 s. Write endpoints therefore have
 * to drop the affected prefix — the stores refetch right after a save, and
 * without the invalidation that refetch is replayed from the cache, so a
 * just-created product or a just-saved setting never appears in the UI.
 */
describe("write paths invalidate the GET response cache", () => {
  beforeEach(() => {
    clearRequestCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    clearRequestCache();
  });

  it("refetches the product list after a product is created", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse([{ id: 1 }]))
      .mockResolvedValueOnce(jsonResponse({ id: 2 }))
      .mockResolvedValueOnce(jsonResponse([{ id: 1 }, { id: 2 }]));
    vi.stubGlobal("fetch", fetchMock);

    await expect(productApi.listProducts({ limit: 200 })).resolves.toEqual([{ id: 1 }]);
    // Second read inside the TTL is served from the cache, not the network.
    await expect(productApi.listProducts({ limit: 200 })).resolves.toEqual([{ id: 1 }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await productApi.createProduct({} as CreateProductPayload);
    await expect(productApi.listProducts({ limit: 200 })).resolves.toEqual([{ id: 1 }, { id: 2 }]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("refetches the product operations detail after a metric is saved", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ operations: "before" }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ operations: "after" }));
    vi.stubGlobal("fetch", fetchMock);

    await productApi.fetchProductOperations(9, "2026-12-05");
    await productApi.upsertMetric(9, {} as never);
    await expect(productApi.fetchProductOperations(9, "2026-12-05")).resolves.toEqual({
      operations: "after"
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("refetches the profit plan list after a setting is saved", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse([{ productId: 7, margin: 0.1 }]))
      .mockResolvedValueOnce(jsonResponse({ setting: {}, plan: null }))
      .mockResolvedValueOnce(jsonResponse([{ productId: 7, margin: 0.3 }]));
    vi.stubGlobal("fetch", fetchMock);

    await expect(profitApi.listPlans({ date: "2026-12-05" })).resolves.toEqual([
      { productId: 7, margin: 0.1 }
    ]);
    await profitApi.upsertSetting(7, {} as never);
    await expect(profitApi.listPlans({ date: "2026-12-05" })).resolves.toEqual([
      { productId: 7, margin: 0.3 }
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("keeps unrelated GET cache entries when a write only drops its own prefix", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ setting: {}, plan: null } as ProfitSettingResponse))
      .mockResolvedValueOnce(jsonResponse([{ productId: 7 }]))
      .mockResolvedValueOnce(jsonResponse([{ productId: 7 }]));
    vi.stubGlobal("fetch", fetchMock);

    await profitApi.upsertSetting(7, {} as never);
    await productApi.listProducts({ limit: 200 });
    await productApi.listProducts({ limit: 200 });
    // The product list was fetched after the write, so the second read is cached.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
