import type { DetailRetryState } from "@amazon-monitor/shared";

/** How long until the collector may retry this ASIN's detail page. */
export function detailCooldownLabel(
  state: Pick<DetailRetryState, "nextRetryAt">,
  now = Date.now()
): string {
  if (!state.nextRetryAt) return "未冷却";
  const until = new Date(state.nextRetryAt).getTime();
  if (!Number.isFinite(until)) return "冷却时间未知";
  const remaining = until - now;
  if (remaining <= 0) return "可重试";
  const minutes = Math.round(remaining / 60_000);
  if (minutes < 60) return `${Math.max(1, minutes)} 分钟后重试`;
  const hours = Math.round(minutes / 60);
  return `${hours} 小时后重试`;
}

/** One line of failure context for the cooldown table. */
export function detailRetryFailureLabel(state: Pick<DetailRetryState, "consecutiveFailures">): string {
  if (state.consecutiveFailures <= 0) return "无失败";
  return `连续失败 ${state.consecutiveFailures} 次`;
}

/** States whose failure streak recovered within the given window (newest first). */
export function recentlyRecoveredStates(
  states: readonly DetailRetryState[],
  options: { days?: number; now?: number } = {}
): DetailRetryState[] {
  const now = options.now ?? Date.now();
  const since = now - Math.max(1, options.days ?? 7) * 86_400_000;
  return states
    .filter((state) => {
      if (!state.lastRecoveredAt || state.recoveredCount <= 0) return false;
      const recoveredAt = new Date(state.lastRecoveredAt).getTime();
      return Number.isFinite(recoveredAt) && recoveredAt >= since;
    })
    .sort((left, right) => new Date(right.lastRecoveredAt!).getTime() - new Date(left.lastRecoveredAt!).getTime());
}
