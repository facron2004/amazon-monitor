import type { NotificationSchedule, NotificationSendLog } from "@amazon-monitor/shared";
import { buildNotificationExcelAttachment } from "./excel-report.js";
import type { Store } from "./store.js";
import { isoDate } from "./pipeline.js";
import {
  buildFeishuNotificationContent,
  buildNotificationDashboardUrl,
  buildNotificationEmailContents,
  buildReportExcelDownloadUrl
} from "./notifications/content.js";
import { formatLocalDate, formatLocalTime } from "./notifications/schedule-time.js";
import { redactNotificationTarget } from "./notifications/redact-target.js";
import { RealNotificationSender, type NotificationSender } from "./notifications/senders.js";

export { loadEnv } from "./notifications/env.js";
export {
  buildFeishuNotificationContent,
  buildNotificationContent,
  buildNotificationDashboardUrl,
  buildNotificationEmailContents,
  buildNotificationSummaryHtmlContent,
  buildReportExcelDownloadUrl
} from "./notifications/content.js";
export { RealNotificationSender, resolveSmtpConfig, type NotificationSender, type ResolvedSmtpConfig } from "./notifications/senders.js";

export async function sendNotificationSchedule(
  store: Store,
  schedule: NotificationSchedule,
  date = isoDate(),
  sender: NotificationSender = new RealNotificationSender()
): Promise<NotificationSendLog> {
  const sentAt = new Date().toISOString();
  const summary = store.getDashboardSummary(date, schedule.orgId);
  const emailContents = schedule.channel === "email"
    ? buildNotificationEmailContents(store, date, summary, schedule.orgId)
    : null;
  const content =
    schedule.channel === "feishu"
      ? buildFeishuNotificationContent(store, date, summary, buildReportExcelDownloadUrl(date), schedule.orgId)
      : emailContents!.content;
  const htmlContent = emailContents?.htmlContent;
  const attachments = schedule.channel === "email"
    ? [buildNotificationExcelAttachment(store, date, schedule.orgId)]
    : undefined;

  try {
    const result = await sender.send(schedule, date, content, htmlContent, attachments);
    return logNotificationResult(store, schedule, date, sentAt, "success", result.message);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return logNotificationResult(store, schedule, date, sentAt, "failed", null, message);
  }
}

function logNotificationResult(
  store: Store,
  schedule: NotificationSchedule,
  date: string,
  sentAt: string,
  status: "success" | "failed",
  message: string | null,
  errorMessage?: string | null
): NotificationSendLog {
  store.markNotificationScheduleSent(schedule.id, {
    sentAt,
    sentDate: date,
    status,
    errorMessage: errorMessage ?? null
  }, schedule.orgId);
  return store.insertNotificationSendLog({
    orgId: schedule.orgId,
    scheduleId: schedule.id,
    scheduleName: schedule.name,
    channel: schedule.channel,
    // Redact before persisting: a webhook target is a credential and the send log is
    // readable far more widely than the schedule row (P2-1, docs/code-review/security.md).
    target: redactNotificationTarget(schedule.channel, schedule.target),
    reportDate: date,
    status,
    message,
    errorMessage: errorMessage ?? null,
    sentAt
  });
}

export async function sendDueNotificationSchedules(
  store: Store,
  now = new Date(),
  sender: NotificationSender = new RealNotificationSender()
): Promise<NotificationSendLog[]> {
  const logs: NotificationSendLog[] = [];
  const schedules = store.listNotificationSchedules().filter((schedule) => {
    const localDate = formatLocalDate(now, schedule.timezone);
    const localTime = formatLocalTime(now, schedule.timezone);
    return schedule.status === "enabled" && localTime >= schedule.sendTime && schedule.lastSentDate !== localDate;
  });

  for (const schedule of schedules) {
    const reportDate = formatLocalDate(now, schedule.timezone);
    if (!canAttemptNotificationNow(store, schedule, reportDate, now)) continue;
    logs.push(await sendNotificationSchedule(store, schedule, reportDate, sender));
  }

  return logs;
}

// A report date is a successful-delivery quota, not an attempt quota. Failed sends
// remain visible in the schedule/log history and get two bounded retries. Keeping the
// retry decision in the existing send logs also preserves it across API restarts without
// changing the public schedule shape or adding a second notification status enum.
const NOTIFICATION_MAX_ATTEMPTS_PER_REPORT_DATE = 3;
const NOTIFICATION_RETRY_BASE_DELAY_MS = 60_000;
const NOTIFICATION_RETRY_MAX_DELAY_MS = 5 * 60_000;

function canAttemptNotificationNow(
  store: Store,
  schedule: NotificationSchedule,
  reportDate: string,
  now: Date
): boolean {
  const attempts = store.listNotificationSendLogs(1000, 0, schedule.orgId)
    .filter((log) => log.scheduleId === schedule.id && log.reportDate === reportDate)
    .sort((left, right) => right.id - left.id);
  if (attempts.some((log) => log.status === "success")) return false;

  const failureCount = attempts.filter((log) => log.status === "failed").length;
  if (failureCount >= NOTIFICATION_MAX_ATTEMPTS_PER_REPORT_DATE) return false;
  if (failureCount === 0) return true;

  const latestFailure = attempts[0];
  const lastAttemptAt = Date.parse(latestFailure.sentAt);
  if (!Number.isFinite(lastAttemptAt)) return false;
  const retryDelayMs = Math.min(
    NOTIFICATION_RETRY_BASE_DELAY_MS * 2 ** (failureCount - 1),
    NOTIFICATION_RETRY_MAX_DELAY_MS
  );
  return now.getTime() >= lastAttemptAt + retryDelayMs;
}
