import { tabs, type TabKey } from "../constants/tabs";

const TAB_KEYS = new Set<TabKey>(tabs.map((tab) => tab.key));

export function readTabFromLocation(location: Pick<Location, "hash" | "search">): TabKey {
  const hash = location.hash.replace(/^#/, "");
  const hashQuery = new URLSearchParams(hash.startsWith("?") ? hash.slice(1) : hash);
  const view = hashQuery.get("view") ?? new URLSearchParams(location.search).get("view");
  return view && TAB_KEYS.has(view as TabKey) ? view as TabKey : "overview";
}

export function readDateFromLocation(location: Pick<Location, "hash" | "search">): string | null {
  const hash = location.hash.replace(/^#/, "");
  const hashQuery = new URLSearchParams(hash.startsWith("?") ? hash.slice(1) : hash);
  const value = hashQuery.get("date") ?? new URLSearchParams(location.search).get("date");
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

export function dateLocationSearch(date: string, currentSearch: string): string {
  const params = new URLSearchParams(currentSearch);
  if (date) params.set("date", date);
  else params.delete("date");
  const query = params.toString();
  return query ? `?${query}` : "";
}

export function tabLocationSearch(tab: TabKey, currentSearch: string): string {
  const params = new URLSearchParams(currentSearch);
  if (tab === "overview") params.delete("view");
  else params.set("view", tab);
  const query = params.toString();
  return query ? `?${query}` : "";
}
