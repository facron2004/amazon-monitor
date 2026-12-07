import { computed, ref, type ComputedRef, type Ref } from "vue";
import type { TabKey } from "../constants/tabs";

/**
 * Loading state for every data view, plus the global `collecting` flag.
 *
 * The aggregate used to be a hand-written `a || b || c || …` chain, and it
 * silently drifted: `tasksLoading` / `sopsLoading` were added to the map below
 * as tabs appeared but never appended to the chain, so the topbar refresh button
 * stayed clickable while the Tasks / SOP view was loading and the status label
 * read "就绪" instead of "刷新中".
 *
 * Keying the flags by `TabKey` makes that class of bug impossible:
 * - `Record<TabKey, Ref<boolean>>` is exhaustive, so a new tab fails the type
 *   check until it gets a flag here.
 * - `loading` derives from the same map it is defined next to, so a flag can't
 *   be part of the map and missing from the aggregate.
 */
export interface ViewLoading {
  /** Per-tab loading flag. The skeleton/spinner for a view reads its own entry. */
  views: Record<TabKey, Ref<boolean>>;
  /** True while a collection run is in flight (global, not per view). */
  collecting: Ref<boolean>;
  /**
   * True while *any* view or the collection is loading. Drives the topbar
   * status label and the global refresh / collect buttons.
   */
  loading: ComputedRef<boolean>;
  /** Clear every view flag (a new load or a session boundary invalidates them all). */
  reset(): void;
}

export function useViewLoading(): ViewLoading {
  const views: Record<TabKey, Ref<boolean>> = {
    overview: ref(false),
    categories: ref(false),
    keywords: ref(false),
    competitors: ref(false),
    products: ref(false),
    inventory: ref(false),
    profit: ref(false),
    "listing-health": ref(false),
    ads: ref(false),
    "review-voc": ref(false),
    "action-center": ref(false),
    "agent-os": ref(false),
    "ai-agents": ref(false),
    tasks: ref(false),
    promotions: ref(false),
    sops: ref(false),
    rules: ref(false),
    "data-sources": ref(false),
    alerts: ref(false),
    reports: ref(false),
    notifications: ref(false),
    logs: ref(false)
  };
  const collecting = ref(false);
  const loading = computed(() => collecting.value || Object.values(views).some((flag) => flag.value));

  function reset() {
    for (const flag of Object.values(views)) {
      flag.value = false;
    }
  }

  return { views, collecting, loading, reset };
}
