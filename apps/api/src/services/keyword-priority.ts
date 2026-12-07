import type { KeywordMonitor, KeywordPriority } from "@amazon-monitor/shared";

/** S 级核心词先执行，保证队列拥塞时优先刷新最重要的监控目标。 */
const PRIORITY_RANK: Record<KeywordPriority, number> = { S: 0, A: 1, B: 2, C: 3 };

export function sortKeywordsByPriority<T extends Pick<KeywordMonitor, "priority" | "id">>(keywords: readonly T[]): T[] {
  return [...keywords].sort((left, right) => {
    const rank = PRIORITY_RANK[left.priority] - PRIORITY_RANK[right.priority];
    return rank !== 0 ? rank : left.id - right.id;
  });
}
