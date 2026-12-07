import type {
  ProductProfitActionTaskResponse,
  ProductProfitPlan,
  ProductProfitPlanFilter,
  ProductProfitSetting,
  UpsertProductProfitSettingInput
} from "@amazon-monitor/shared";
import { clearRequestCache, request, setOptional } from "./api-base";

export type ProfitSettingPayload = Omit<UpsertProductProfitSettingInput, "productId">;

export interface ProfitSettingResponse {
  setting: ProductProfitSetting;
  plan: ProductProfitPlan | null;
}

export type ProfitPlanQuery = Omit<ProductProfitPlanFilter, "orgId">;

export const profitApi = {
  listPlans: (query: ProfitPlanQuery = {}) =>
    request<ProductProfitPlan[]>(`/profit/plans?${buildQuery(query).toString()}`),
  getPlan: (productId: number, date?: string) =>
    request<ProductProfitPlan>(`/products/${productId}/profit-plan${date ? `?date=${encodeURIComponent(date)}` : ""}`),
  createActionTask: (productId: number, actionKind: string, date?: string) =>
    write<ProductProfitActionTaskResponse>(`/products/${productId}/profit-plan/task`, { actionKind, date }),
  upsertSetting: (productId: number, payload: ProfitSettingPayload) =>
    write<ProfitSettingResponse>(`/products/${productId}/profit-setting`, payload)
};

/**
 * A saved profit setting changes both the plan rows and the product detail, so
 * both cached prefixes are dropped. Otherwise the store's post-save refetch is
 * served from the 8 s GET cache and the list still shows the old margin.
 */
async function write<T>(path: string, body: unknown): Promise<T> {
  const result = await request<T>(path, { method: "POST", body: JSON.stringify(body) });
  clearRequestCache("/profit");
  clearRequestCache("/products");
  return result;
}

function buildQuery(query: ProfitPlanQuery): URLSearchParams {
  const params = new URLSearchParams();
  setOptional(params, "date", query.date);
  setOptional(params, "productId", query.productId);
  setOptional(params, "q", query.q?.trim());
  setOptional(params, "level", query.level);
  setOptional(params, "limit", query.limit);
  setOptional(params, "offset", query.offset);
  return params;
}
