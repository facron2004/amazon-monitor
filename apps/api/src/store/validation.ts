import type { CategoryMonitorInput, NotificationScheduleInput } from "@amazon-monitor/shared";
import { assertAmazonNavigationUrl } from "@amazon-monitor/shared";

export function validateNotificationInput(input: NotificationScheduleInput): void {
  if (!input.name?.trim()) {
    throw new Error("Notification name is required");
  }
  if (input.channel !== "email" && input.channel !== "feishu") {
    throw new Error("Notification channel must be email or feishu");
  }
  if (!input.target?.trim()) {
    throw new Error("Notification target is required");
  }
  if (!/^\d{2}:\d{2}$/.test(input.sendTime)) {
    throw new Error("sendTime must be HH:mm");
  }
  const [hour, minute] = input.sendTime.split(":").map(Number);
  if (hour > 23 || minute > 59) {
    throw new Error("sendTime must be HH:mm");
  }
  if (input.status && input.status !== "enabled" && input.status !== "disabled") {
    throw new Error("Notification status must be enabled or disabled");
  }
}

export function validateCategoryInput(input: CategoryMonitorInput): void {
  if (!input.name?.trim()) {
    throw new Error("Category name is required");
  }
  if (!input.marketplace?.trim()) {
    throw new Error("Category marketplace is required");
  }
  if (!input.categoryUrl?.trim()) {
    throw new Error("Category URL is required");
  }
  try {
    new URL(input.categoryUrl);
  } catch {
    throw new Error("Category URL must be a valid URL");
  }
  // 存储层最后一道防线：categoryUrl 是采集器的导航目标。路由层已经用严格的
  // Amazon 白名单校验过用户输入，但从 agent tool / 数据导入 / 恢复备份 / 手改行
  // 进来的 URL 会绕过路由，不能让它把任意 origin（云元数据、内网地址）落库后
  // 再交给 Playwright。这里用导航侧口径（Amazon-owned host，比白名单宽松，
  // 兼容历史数据里的 amazon.in / m.amazon.com），保证既拦得住又能采得动。
  assertAmazonNavigationUrl(input.categoryUrl, "categoryUrl");
  if (input.status && input.status !== "enabled" && input.status !== "disabled") {
    throw new Error("Category status must be enabled or disabled");
  }
}

export function normalizeTopN(value: number | undefined): number {
  const parsed = Number(value ?? 100);
  if (!Number.isFinite(parsed)) {
    return 100;
  }
  return Math.min(100, Math.max(1, Math.floor(parsed)));
}
