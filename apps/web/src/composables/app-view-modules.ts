import type { TabKey } from "../constants/tabs";

/**
 * Dynamic imports of every sidebar view.
 *
 * The registry exists because two consumers need the *same* `import()`
 * specifier: the async component wrapper in `App.vue`, and `preloadAppView`
 * below. Vite and the browser dedupe module requests, so preloading a tab in
 * `loadCurrentView` makes its chunk compile/download while the API data is
 * still in flight — by the time the tab skeleton disappears the component is
 * already available instead of leaving the panel empty.
 */
export const appViewModules = {
  overview: () => import("../components/OverviewView.vue"),
  categories: () => import("../components/CategoriesView.vue"),
  keywords: () => import("../components/KeywordsView.vue"),
  competitors: () => import("../components/CompetitorsView.vue"),
  products: () => import("../components/ProductsView.vue"),
  inventory: () => import("../components/InventoryView.vue"),
  profit: () => import("../components/ProfitView.vue"),
  "listing-health": () => import("../components/ListingHealthView.vue"),
  ads: () => import("../components/AdsView.vue"),
  "review-voc": () => import("../components/ReviewVocView.vue"),
  "action-center": () => import("../components/ActionCenterPanel.vue"),
  "agent-os": () => import("../components/AgentOsView.vue"),
  "ai-agents": () => import("../components/AiAgentsView.vue"),
  tasks: () => import("../components/TasksView.vue"),
  promotions: () => import("../components/PromotionsView.vue"),
  sops: () => import("../components/SopsView.vue"),
  rules: () => import("../components/RulesView.vue"),
  "data-sources": () => import("../components/DataSourcesView.vue"),
  alerts: () => import("../components/AlertsView.vue"),
  reports: () => import("../components/ReportsView.vue"),
  notifications: () => import("../components/NotificationsView.vue"),
  logs: () => import("../components/CollectorsView.vue"),
} as const satisfies Record<TabKey, () => Promise<unknown>>;

/**
 * Memoises the in-flight `import()` per tab. A rejection is *not* memoised:
 * the next visit must be able to try again (the retry/auto-reload path in
 * `asyncAppView` owns the recovery, this helper must never make a transient
 * failure permanent).
 */
export function createAppViewPreloader(
  loaders: Readonly<Record<string, () => Promise<unknown>>>
): (tab: TabKey) => Promise<unknown> {
  const inFlight = new Map<string, Promise<unknown>>();

  return function preload(tab: TabKey): Promise<unknown> {
    const existing = inFlight.get(tab);
    if (existing) return existing;

    const request = loaders[tab]().then(
      (module) => module,
      (error: unknown) => {
        inFlight.delete(tab);
        throw error;
      }
    );
    inFlight.set(tab, request);
    return request;
  };
}

export const preloadAppView = createAppViewPreloader(appViewModules);
