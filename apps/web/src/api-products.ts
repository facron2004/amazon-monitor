import type {
  CreateOwnedProductInput,
  OwnedProduct,
  OwnedProductDetail,
  OwnedProductListItem,
  OwnedProductOperationsDetail,
  OwnedProductStatus,
  UpsertOwnedProductDailyMetricInput
} from "@amazon-monitor/shared";
import { clearRequestCache, request } from "./api-base";

export interface ProductListQuery {
  status?: OwnedProductStatus | "all";
  storeId?: number;
  marketplace?: string;
  brand?: string;
  q?: string;
  date?: string;
  limit?: number;
  offset?: number;
}

export type CreateProductPayload = Omit<CreateOwnedProductInput, "orgId">;
export type UpdateProductPayload = Partial<CreateProductPayload>;
export type UpsertProductMetricPayload = Omit<UpsertOwnedProductDailyMetricInput, "productId">;

function productListQuery(params: ProductListQuery = {}): string {
  const query = new URLSearchParams();
  if (params.status && params.status !== "all") query.set("status", params.status);
  if (params.storeId !== undefined) query.set("storeId", String(params.storeId));
  if (params.marketplace) query.set("marketplace", params.marketplace);
  if (params.brand) query.set("brand", params.brand);
  if (params.q) query.set("q", params.q);
  if (params.date) query.set("date", params.date);
  if (params.limit !== undefined) query.set("limit", String(params.limit));
  if (params.offset !== undefined) query.set("offset", String(params.offset));
  const text = query.toString();
  return text ? `?${text}` : "";
}

export const productApi = {
  listProducts: (params: ProductListQuery = {}) =>
    request<OwnedProductListItem[]>(`/products${productListQuery(params)}`),

  createProduct: (payload: CreateProductPayload) => write<OwnedProduct>("/products", "POST", payload),

  updateProduct: (id: number, payload: UpdateProductPayload) =>
    write<OwnedProduct>(`/products/${id}`, "PATCH", payload),

  fetchProductDetail: (id: number, date?: string) =>
    request<OwnedProductDetail>(`/products/${id}${date ? `?date=${encodeURIComponent(date)}` : ""}`),

  fetchProductOperations: (id: number, date?: string) =>
    request<OwnedProductOperationsDetail>(
      `/products/${id}/operations${date ? `?date=${encodeURIComponent(date)}` : ""}`
    ),

  upsertMetric: (productId: number, payload: UpsertProductMetricPayload) =>
    write<unknown>(`/products/${productId}/metrics`, "POST", payload)
};

/**
 * Every write drops the cached GET responses under `/products…`. Without it the
 * 8 s response cache replays the pre-write list/detail immediately after the
 * store refetches, so a just-created product (or a just-saved metric / store
 * assignment) never shows up in the UI until the TTL expires.
 */
async function write<T>(path: string, method: "POST" | "PATCH", body: unknown): Promise<T> {
  const result = await request<T>(path, { method, body: JSON.stringify(body) });
  clearRequestCache("/products");
  return result;
}
