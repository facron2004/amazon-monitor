import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import type { NotificationSchedule, NotificationSendLog } from "@amazon-monitor/shared";
import { clearRequestCache } from "../api-base";
import { beginSessionBoundary } from "../session-boundary";
import type { NotificationForm } from "../types/notification";
import { confirmAction } from "../utils/confirm-action";
import { useNotificationActions } from "./useNotificationActions";

vi.mock("../utils/confirm-action", () => ({ confirmAction: vi.fn(async () => true) }));

interface FakeRequest {
  method: string;
  url: string;
}

interface FakeServerOptions {
  schedules: NotificationSchedule[];
  deleteStatus?: number;
}

function buildSchedule(id: number, name: string, sendTime: string): NotificationSchedule {
  return {
    id,
    orgId: 1,
    name,
    channel: "email",
    target: `user${id}@example.com`,
    sendTime,
    timezone: "Asia/Shanghai",
    status: "enabled",
    lastSentAt: null,
    lastSentDate: null,
    lastStatus: null,
    lastError: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z"
  };
}

function installFakeServer(options: FakeServerOptions): FakeRequest[] {
  const requests: FakeRequest[] = [];
  const schedules = options.schedules;

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = String(input);
    requests.push({ method, url });

    if (method === "GET" && url.startsWith("/api/notifications/schedules")) {
      return Response.json(schedules);
    }
    if (method === "GET" && url.startsWith("/api/notifications/logs")) {
      return Response.json([] as NotificationSendLog[]);
    }
    if (method === "DELETE") {
      const status = options.deleteStatus ?? 204;
      if (status !== 204) {
        return Response.json({ message: "notification schedule not found" }, { status });
      }
      const id = Number(url.split("/").pop());
      const index = schedules.findIndex((row) => row.id === id);
      if (index >= 0) schedules.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      const id = Number(url.split("/").pop());
      const row = schedules.find((item) => item.id === id);
      const patch = JSON.parse(String(init?.body ?? "{}")) as Partial<NotificationSchedule>;
      if (row) Object.assign(row, patch);
      return Response.json(row);
    }
    return Response.json(schedules);
  });

  return requests;
}

function createActions(options: FakeServerOptions) {
  const requests = installFakeServer(options);
  const notificationSchedules = ref<NotificationSchedule[]>([]);
  const notificationLogs = ref<NotificationSendLog[]>([]);
  const notificationForm = ref<NotificationForm>({
    name: "",
    channel: "email",
    target: "",
    sendTime: "09:00",
    timezone: "Asia/Shanghai",
    status: "enabled"
  });
  const sendingScheduleId = ref<number | null>(null);
  const messages = { action: [] as string[], error: [] as string[] };

  const actions = useNotificationActions({
    date: ref("2026-11-26"),
    notificationSchedules,
    notificationLogs,
    notificationForm,
    sendingScheduleId,
    clearMessages: () => {
      messages.action.length = 0;
      messages.error.length = 0;
    },
    setAction: (message) => messages.action.push(message),
    setError: (message) => messages.error.push(message)
  });

  return { actions, notificationSchedules, messages, requests };
}

describe("useNotificationActions delete", () => {
  beforeEach(() => {
    beginSessionBoundary({ organizationId: 1, userId: 1 });
    vi.mocked(confirmAction).mockResolvedValue(true);
  });

  afterEach(() => {
    beginSessionBoundary(null);
    clearRequestCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("removes the deleted plan from the list", async () => {
    const { actions, notificationSchedules, messages } = createActions({
      schedules: [buildSchedule(2, "ice maker", "09:00"), buildSchedule(3, "ice maker", "14:00")]
    });

    await actions.loadNotifications();
    expect(notificationSchedules.value.map((row) => row.id)).toEqual([2, 3]);

    await actions.removeNotification(notificationSchedules.value[0]!);

    expect(notificationSchedules.value.map((row) => row.id)).toEqual([3]);
    expect(messages.error).toEqual([]);
    expect(messages.action).toContain("通知计划已删除");
  });

  it("refetches the list after the delete instead of reusing the cached response", async () => {
    const { actions, notificationSchedules, requests } = createActions({
      schedules: [buildSchedule(2, "ice maker", "09:00"), buildSchedule(3, "ice maker", "14:00")]
    });

    await actions.loadNotifications();
    await actions.removeNotification(notificationSchedules.value[0]!);

    const scheduleGets = requests.filter(
      (item) => item.method === "GET" && item.url === "/api/notifications/schedules"
    );
    const deleteIndex = requests.findIndex((item) => item.method === "DELETE");
    const lastGetIndex = requests.map((item) => item.method).lastIndexOf("GET");

    expect(scheduleGets).toHaveLength(2);
    expect(deleteIndex).toBeGreaterThanOrEqual(0);
    expect(lastGetIndex).toBeGreaterThan(deleteIndex);
  });

  it("does nothing when the confirmation is dismissed", async () => {
    const { actions, notificationSchedules, requests } = createActions({
      schedules: [buildSchedule(2, "ice maker", "09:00")]
    });
    vi.mocked(confirmAction).mockResolvedValueOnce(false);

    await actions.loadNotifications();
    await actions.removeNotification(notificationSchedules.value[0]!);

    expect(requests.some((item) => item.method === "DELETE")).toBe(false);
    expect(notificationSchedules.value.map((row) => row.id)).toEqual([2]);
  });

  it("treats a 404 as already deleted", async () => {
    const serverSchedules = [buildSchedule(2, "ice maker", "09:00")];
    const { actions, notificationSchedules, messages } = createActions({
      schedules: serverSchedules,
      deleteStatus: 404
    });

    await actions.loadNotifications();
    serverSchedules.length = 0;
    await actions.removeNotification(notificationSchedules.value[0]!);

    expect(notificationSchedules.value).toEqual([]);
    expect(messages.error).toEqual([]);
    expect(messages.action).toContain("通知计划已删除");
  });

  it("restores the row and reports the failure when the delete is rejected", async () => {
    const { actions, notificationSchedules, messages } = createActions({
      schedules: [buildSchedule(2, "ice maker", "09:00")],
      deleteStatus: 403
    });

    await actions.loadNotifications();
    await actions.removeNotification(notificationSchedules.value[0]!);

    expect(notificationSchedules.value.map((row) => row.id)).toEqual([2]);
    expect(messages.error).toHaveLength(1);
    // 403 is normalized to role-specific guidance by the API layer; the user
    // never sees the raw server body for permission rejections.
    expect(messages.error[0]).toContain("当前账号为只读角色");
  });
});

describe("useNotificationActions toggle", () => {
  beforeEach(() => {
    beginSessionBoundary({ organizationId: 1, userId: 1 });
  });

  afterEach(() => {
    beginSessionBoundary(null);
    clearRequestCache();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows the new status immediately instead of the cached row", async () => {
    const { actions, notificationSchedules } = createActions({
      schedules: [buildSchedule(2, "ice maker", "09:00")]
    });

    await actions.loadNotifications();
    await actions.toggleNotification(notificationSchedules.value[0]!);

    expect(notificationSchedules.value[0]?.status).toBe("disabled");
  });
});
