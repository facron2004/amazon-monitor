import { computed } from "vue";
import { tabs, type TabKey } from "../constants/tabs";
import { useWriteAccess } from "./useWriteAccess";

/** Single source for sidebar, command palette and direct URL access. */
export function useVisibleTabs() {
  const { canWrite: canViewProfit } = useWriteAccess("view_profit");
  const { canWrite: canViewAds } = useWriteAccess("view_ads");
  const visibleTabs = computed(() => tabs.filter((tab) =>
    (tab.key !== "profit" || canViewProfit.value)
    && (tab.key !== "ads" || canViewAds.value)
  ));
  function canAccessTab(tab: TabKey): boolean {
    return visibleTabs.value.some((item) => item.key === tab);
  }
  return { visibleTabs, canAccessTab };
}
