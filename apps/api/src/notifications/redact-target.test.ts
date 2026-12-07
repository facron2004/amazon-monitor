import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sendNotificationSchedule, type NotificationSender } from "../notifier.js";
import { createStore, initSchema } from "../store.js";
import { redactNotificationTarget } from "./redact-target.js";

const FEISHU_TARGET = "https://open.feishu.cn/open-apis/bot/v2/hook/01234567-89ab-cdef-0123-456789abcdef";
const LARK_TARGET = "https://open.larksuite.com/open-apis/bot/v2/hook/a1b2c3d4e5f6";

describe("redactNotificationTarget", () => {
  it("keeps host + path branch + last 4 characters of a Feishu webhook token", () => {
    expect(redactNotificationTarget("feishu", FEISHU_TARGET)).toBe("https://open.feishu.cn/…/hook/****cdef");
    expect(redactNotificationTarget("feishu", LARK_TARGET)).toBe("https://open.larksuite.com/…/hook/****e5f6");
  });

  it("drops the query string so a signed webhook secret never reaches the log", () => {
    const redacted = redactNotificationTarget("feishu", `${FEISHU_TARGET}?sign=topsecret`);
    expect(redacted).toBe("https://open.feishu.cn/…/hook/****cdef");
    expect(redacted).not.toContain("topsecret");
  });

  it("leaves email targets untouched (they are not credentials)", () => {
    expect(redactNotificationTarget("email", "ops@example.com")).toBe("ops@example.com");
    expect(redactNotificationTarget("email", "  ops@example.com  ")).toBe("  ops@example.com  ");
  });

  it("redacts any http(s) target even when the channel is mislabelled", () => {
    expect(redactNotificationTarget("email", FEISHU_TARGET)).toBe("https://open.feishu.cn/…/hook/****cdef");
  });

  it("masks a non-URL target down to its tail instead of leaking it", () => {
    expect(redactNotificationTarget("feishu", "hook-token-value")).toBe("****alue");
    expect(redactNotificationTarget("feishu", "abc")).toBe("****");
  });

  it("never returns the raw token for any realistic webhook shape", () => {
    const shapes = [
      FEISHU_TARGET,
      "https://open.feishu.cn/hook/abcdef",
      "https://open.feishu.cn/",
      "https://open.feishu.cn/x?a=b"
    ];
    for (const target of shapes) {
      const redacted = redactNotificationTarget("feishu", target);
      expect(redacted).toContain("open.feishu.cn");
      expect(redacted).not.toContain("01234567");
      expect(redacted.length).toBeLessThan(target.length + 32);
    }
  });
});

class RecordingSender implements NotificationSender {
  async send(): Promise<{ message: string }> {
    return { message: "Feishu webhook sent" };
  }
}

describe("notification send log target redaction", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    initSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  it("persists a redacted webhook target but keeps the schedule able to send", async () => {
    const store = createStore(db);
    const schedule = store.createNotificationSchedule({
      name: "daily feishu",
      channel: "feishu",
      target: FEISHU_TARGET,
      sendTime: "09:30",
      timezone: "Asia/Shanghai",
      status: "enabled"
    });

    const log = await sendNotificationSchedule(store, schedule, "2026-12-05", new RecordingSender());

    expect(log.target).toBe("https://open.feishu.cn/…/hook/****cdef");
    expect(log.target).not.toContain("01234567");

    const persisted = store.listNotificationSendLogs(10, 0);
    expect(persisted).toHaveLength(1);
    expect(persisted[0]?.target).toBe("https://open.feishu.cn/…/hook/****cdef");

    // The schedule row keeps the full URL: it is the only copy the sender needs.
    expect(store.getNotificationSchedule(schedule.id)?.target).toBe(FEISHU_TARGET);
  });

  it("keeps an email send log readable", async () => {
    const store = createStore(db);
    const schedule = store.createNotificationSchedule({
      name: "daily email",
      channel: "email",
      target: "ops@example.com",
      sendTime: "09:30",
      timezone: "Asia/Shanghai",
      status: "enabled"
    });

    const log = await sendNotificationSchedule(store, schedule, "2026-12-05", new RecordingSender());

    expect(log.target).toBe("ops@example.com");
  });

  it("redacts the target of a failed delivery too", async () => {
    const store = createStore(db);
    const schedule = store.createNotificationSchedule({
      name: "failing feishu",
      channel: "feishu",
      target: FEISHU_TARGET,
      sendTime: "09:30",
      timezone: "Asia/Shanghai",
      status: "enabled"
    });
    const failing: NotificationSender = {
      async send() {
        throw new Error("Feishu webhook failed with HTTP 400");
      }
    };

    const log = await sendNotificationSchedule(store, schedule, "2026-12-05", failing);

    expect(log.status).toBe("failed");
    expect(log.target).toBe("https://open.feishu.cn/…/hook/****cdef");
    expect(store.listNotificationSendLogs(10, 0)[0]?.target).not.toContain("01234567");
  });
});
