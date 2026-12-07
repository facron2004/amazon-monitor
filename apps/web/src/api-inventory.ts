import type {
  InventoryPlanListFilter,
  InventoryPlanTaskResponse,
  InventoryReplenishmentPlan,
  InventoryReplenishmentSetting,
  UpsertInventoryReplenishmentSettingInput
} from "@amazon-monitor/shared";
import { clearRequestCache, request, setOptional } from "./api-base";

export type InventorySettingPayload = Omit<UpsertInventoryReplenishmentSettingInput, "productId">;

export interface InventorySettingResponse {
  setting: InventoryReplenishmentSetting;
  plan: InventoryReplenishmentPlan | null;
}

export type InventoryPlanQuery = Omit<InventoryPlanListFilter, "orgId">;

export const inventoryApi = {
  listPlans: (query: InventoryPlanQuery = {}) =>
    request<InventoryReplenishmentPlan[]>(`/inventory/plans?${buildQuery(query).toString()}`),
  getPlan: (productId: number, date?: string) =>
    request<InventoryReplenishmentPlan>(`/products/${productId}/inventory-plan${date ? `?date=${encodeURIComponent(date)}` : ""}`),
  createTask: (productId: number, date?: string) =>
    write<InventoryPlanTaskResponse>(`/products/${productId}/inventory-plan/task`, { date }),
  upsertSetting: (productId: number, payload: InventorySettingPayload) =>
    write<InventorySettingResponse>(`/products/${productId}/inventory-setting`, payload)
};

/**
 * A saved replenishment setting changes both the plan rows and the product
 * detail, so both cached prefixes are dropped. Otherwise the store's post-save
 * refetch is served from the 8 s GET cache and the list keeps the old lead time.
 */
async function write<T>(path: string, body: unknown): Promise<T> {
  const result = await request<T>(path, { method: "POST", body: JSON.stringify(body) });
  clearRequestCache("/inventory");
  clearRequestCache("/products");
  return result;
}

function buildQuery(query: InventoryPlanQuery): URLSearchParams {
  const params = new URLSearchParams();
  setOptional(params, "date", query.date);
  setOptional(params, "productId", query.productId);
  setOptional(params, "q", query.q?.trim());
  setOptional(params, "level", query.level);
  setOptional(params, "limit", query.limit);
  setOptional(params, "offset", query.offset);
  return params;
}


