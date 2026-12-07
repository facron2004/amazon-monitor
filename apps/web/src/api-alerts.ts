import type { AlertLog } from "@amazon-monitor/shared";
import { request, setOptional } from "./api-base";

export interface AlertPageFilters {
  status?: string;
  level?: string;
  alertType?: string;
  keyword?: string;
  asin?: string;
  limit?: number;
  offset?: number;
}

export interface AlertPage {
  items: AlertLog[];
  total: number;
  limit: number;
  offset: number;
}

export const alertApi = {
  alerts: (date: string) => request<AlertLog[]>(`/alerts?date=${date}&limit=200`),
  alertsPage: (date: string, filters: AlertPageFilters = {}) => {
    const params = new URLSearchParams({ date });
    for (const key of ["status", "level", "alertType", "keyword", "asin"] as const) {
      setOptional(params, key, filters[key]);
    }
    params.set("limit", String(filters.limit ?? 50));
    params.set("offset", String(filters.offset ?? 0));
    return request<AlertPage>(`/alerts/page?${params.toString()}`);
  },
  updateAlertStatus: (id: number, status: AlertLog["status"]) =>
    request<AlertLog>(`/alerts/${id}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status })
    })
};
