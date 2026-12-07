import type {
  ProductListingHealthItem,
  ProductListingSnapshot,
  UpsertProductListingSnapshotInput
} from "@amazon-monitor/shared";
import { clearRequestCache, request, setOptional } from "./api-base";

export interface ListingHealthQuery {
  date?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export type ListingSnapshotPayload = Omit<UpsertProductListingSnapshotInput, "productId">;

export interface ListingSnapshotResponse {
  snapshot: ProductListingSnapshot;
  health: ProductListingHealthItem | null;
}

export const listingHealthApi = {
  list: (query: ListingHealthQuery = {}) =>
    request<ProductListingHealthItem[]>(`/listing-health?${buildQuery(query).toString()}`),
  upsertSnapshot: (productId: number, payload: ListingSnapshotPayload) =>
    writeSnapshot<ListingSnapshotResponse>(`/products/${productId}/listing-snapshots`, payload)
};

/**
 * A saved listing snapshot changes the health rows (and the product detail), so
 * both cached prefixes are dropped — otherwise the store's post-save refetch is
 * replayed from the 8 s GET cache and the new snapshot is invisible.
 */
async function writeSnapshot<T>(path: string, body: unknown): Promise<T> {
  const result = await request<T>(path, { method: "POST", body: JSON.stringify(body) });
  clearRequestCache("/listing-health");
  clearRequestCache("/products");
  return result;
}

function buildQuery(query: ListingHealthQuery): URLSearchParams {
  const params = new URLSearchParams();
  setOptional(params, "date", query.date);
  setOptional(params, "q", query.q?.trim());
  setOptional(params, "limit", query.limit);
  setOptional(params, "offset", query.offset);
  return params;
}
