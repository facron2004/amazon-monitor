import type {
  AdDailyMetric,
  AdsMetricListFilter,
  AdsWorkflowLevel,
  AdsWorkflowResponse,
  UpsertAdDailyMetricInput
} from "@amazon-monitor/shared";
import { clearRequestCache, request, setOptional } from "./api-base";

export type AdsMetricPayload = Omit<UpsertAdDailyMetricInput, "orgId">;

export interface AdsQuery {
  date?: string;
  productId?: number;
  q?: string;
  level?: AdsWorkflowLevel;
  limit?: number;
  offset?: number;
}

export const adsApi = {
  fetchSummary: (query: AdsQuery = {}) =>
    request<AdsWorkflowResponse>(`/ads/summary?${buildQuery(query).toString()}`),
  fetchMetrics: (query: Omit<AdsQuery, "level"> = {}) =>
    request<AdDailyMetric[]>(`/ads/metrics?${buildQuery(query).toString()}`),
  upsertMetric: (payload: AdsMetricPayload) => writeMetric<AdDailyMetric>("/ads/metrics", payload)
};

/**
 * A saved ad metric changes the workflow summary the store refetches right
 * after saving — drop the cached GET responses so the new spend/orders show up
 * instead of the pre-save snapshot held by the 8 s response cache.
 */
async function writeMetric<T>(path: string, body: unknown): Promise<T> {
  const result = await request<T>(path, { method: "POST", body: JSON.stringify(body) });
  clearRequestCache("/ads");
  return result;
}

function buildQuery(query: AdsQuery | Omit<AdsMetricListFilter, "orgId">): URLSearchParams {
  const params = new URLSearchParams();
  setOptional(params, "date", query.date);
  setOptional(params, "productId", query.productId);
  setOptional(params, "q", query.q?.trim());
  setOptional(params, "level", query.level);
  setOptional(params, "limit", query.limit);
  setOptional(params, "offset", query.offset);
  return params;
}


