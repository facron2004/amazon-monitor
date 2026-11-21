import { tabs, type TabKey } from "../constants/tabs";

const TAB_KEYS = new Set<TabKey>(tabs.map((tab) => tab.key));

export function readTabFromLocation(location: Pick<Location, "hash" | "search">): TabKey {
  const hash = location.hash.replace(/^#/, "");
  const hashQuery = new URLSearchParams(hash.startsWith("?") ? hash.slice(1) : hash);
  const view = hashQuery.get("view") ?? new URLSearchParams(location.search).get("view");
  return view && TAB_KEYS.has(view as TabKey) ? view as TabKey : "overview";
}

export function tabLocationSearch(tab: TabKey, currentSearch: string): string {
  const params = new URLSearchParams(currentSearch);
  if (tab === "overview") params.delete("view");
  else params.set("view", tab);
  const query = params.toString();
  return query ? `?${query}` : "";
}
