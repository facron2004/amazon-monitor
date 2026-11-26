import type { NotificationSchedule, NotificationScheduleInput, NotificationSendLog } from "@amazon-monitor/shared";
import { clearRequestCache, request } from "./api-base";
import type { NotificationSendDate } from "./api-types";

/**
 * Every notification write invalidates the cached GET responses for the whole
 * `/notifications` domain. Without it the 8s GET cache would hand back the list
 * from before the mutation, so a deleted plan (or a toggled status) would keep
 * showing on screen until the page was reloaded.
 */
const CACHE_PREFIX = "/notifications";

async function write<T>(path: string, method: "POST" | "PATCH" | "DELETE", body?: unknown): Promise<T> {
  try {
    return await request<T>(path, body === undefined ? { method } : { method, body: JSON.stringify(body) });
  } finally {
    // Also on failure: a 404/409 still means the server state we cached is stale.
    clearRequestCache(CACHE_PREFIX);
  }
}

export const notificationApi = {
  notificationSchedules: () => request<NotificationSchedule[]>("/notifications/schedules"),
  createNotificationSchedule: (payload: NotificationScheduleInput) =>
    write<NotificationSchedule>("/notifications/schedules", "POST", payload),
  updateNotificationSchedule: (id: number, payload: Partial<NotificationScheduleInput>) =>
    write<NotificationSchedule>(`/notifications/schedules/${id}`, "PATCH", payload),
  deleteNotificationSchedule: (id: number) =>
    write<void>(`/notifications/schedules/${id}`, "DELETE"),
  sendNotificationSchedule: (id: number, date: NotificationSendDate) =>
    write<NotificationSendLog>(`/notifications/schedules/${id}/send`, "POST", { date }),
  notificationLogs: () => request<NotificationSendLog[]>("/notifications/logs?limit=200")
};
