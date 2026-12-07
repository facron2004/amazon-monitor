import { computed, nextTick, onUnmounted, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { isoDate } from "@amazon-monitor/shared";
import type { CollectionFreshness, InsightEvent, QueueStats, WorkerStatus } from "@amazon-monitor/shared";
import { categoryApi } from "../api-categories";
import { collectApi } from "../api-collect";
import { useCategoryStore } from "../stores/category";
import { useInsightEventsStore } from "../stores/insightEvents";
import { loadAppView, clearViewCache, isAppViewCached, type AppViewLoaders } from "./app-view-loader";
import { preloadAppView } from "./app-view-modules";
import { useAuthGuard } from "./useAuthGuard";
import { useAppViewEffects } from "./useAppViewEffects";
import { useCategoryIntelligence } from "./useCategoryIntelligence";
import { useCompetitors } from "./useCompetitors";
import { useKeywords } from "./useKeywords";
import { useStatusMessages } from "./useStatusMessages";
import { useViewLoading } from "./useViewLoading";
import { useToast } from "./useToast";
import { useKeywordChart } from "./useKeywordChart";
import { useNotifications } from "./useNotifications";
import { useDashboardData } from "./useDashboardData";
import { useReportsStore } from "../stores/reports";
import { useSessionStore } from "../stores/session";
import { tabs, type TabKey } from "../constants/tabs";
import { toErrorMessage } from "../utils/error-message";
import { useOverviewWorkflowActions } from "./useOverviewWorkflowActions";
import { useOverviewActivityStore } from "../stores/overviewActivity";
import { registerSessionBoundaryListener } from "../session-boundary";
import { createNotificationForm } from "../types/notification";
import { dateLocationSearch, readDateFromLocation, readTabFromLocation, tabLocationSearch } from "./app-view-location";
import { useReportPeriodSwitch } from "./useReportPeriodSwitch";

function currentTabFromLocation(): TabKey {
  if (typeof window === "undefined") return "overview";
  return readTabFromLocation(window.location);
}

function currentDateFromLocation(): string {
  if (typeof window === "undefined") return isoDate();
  return readDateFromLocation(window.location) ?? isoDate();
}

function writeTabToLocation(tab: TabKey, date: string): void {
  if (typeof window === "undefined") return;
  const search = dateLocationSearch(date, tabLocationSearch(tab, window.location.search));
  const next = `${window.location.pathname}${search}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next !== current) window.history.pushState(window.history.state, "", next);
}

function writeDateToLocation(date: string): void {
  if (typeof window === "undefined") return;
  const search = dateLocationSearch(date, window.location.search);
  const next = `${window.location.pathname}${search}`;
  const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (next !== current) window.history.replaceState(window.history.state, "", next);
}

export function useAppController() {
  const session = useSessionStore();
  const { showToast } = useToast();
  const { setChartElement, renderKeywordChart, resizeKeywordChart, disposeKeywordChart } = useKeywordChart();

  const activeTab = ref<TabKey>(currentTabFromLocation());
  const sidebarOpen = ref(false);
  const date = ref(currentDateFromLocation());

  // Per-domain loading states — each tab has its own loading ref. `loading` is
  // the aggregate over all of them (see `useViewLoading`), so the topbar status
  // and the refresh/collect buttons cover every tab, Tasks and SOP included.
  const {
    views: viewLoading,
    collecting,
    loading,
    reset: resetViewLoading
  } = useViewLoading();
  /** Reports-tab loading; also used by the period switch below. */
  const reportsLoading = viewLoading.reports;
  const freshness = ref<CollectionFreshness[]>([]);
  const queueStats = ref<QueueStats | null>(null);
  const workerStatus = ref<WorkerStatus | null>(null);
  const freshnessUnavailable = ref(false);
  const queueStatusUnavailable = ref(false);
  const workerStatusUnavailable = ref(false);
  const freshnessLastSuccessAt = ref<string | null>(null);
  const workerStatusLastSuccessAt = ref<string | null>(null);

  const activeViewLoading = computed(() => viewLoading[activeTab.value].value);
  const viewErrorMessage = ref("");

  const { actionMessage, errorMessage, setAction, setError, clearMessages } = useStatusMessages({ showToast });
  const activeTabLabel = computed(() => tabs.find((tab) => tab.key === activeTab.value)?.label ?? "总览");

  const dashboard = useDashboardData(date);
  const overviewWorkflow = useOverviewWorkflowActions({
    date,
    loadSummary: dashboard.loadSummary,
    setAction,
    setError
  });
  const reportsStore = useReportsStore();
  const reports = storeToRefs(reportsStore);
  // The weekly/monthly selector and its race guard (see `useReportPeriodSwitch`).
  const { reportPeriod, setReportPeriod } = useReportPeriodSwitch({
    date,
    activeTab,
    loading: reportsLoading,
    setErrorMessage: (message) => {
      errorMessage.value = message;
      viewErrorMessage.value = message;
    },
    loadPeriodWorkspace: (targetDate, period) => reportsStore.loadPeriodWorkspace(targetDate, period)
  });
  const categoryStore = useCategoryStore();
  const insightEventsStore = useInsightEventsStore();
  const overviewActivityStore = useOverviewActivityStore();
  const insightEventRefs = storeToRefs(insightEventsStore);
  const { categories: categoryMonitors, selectedCategoryId } = storeToRefs(categoryStore);

  const category = useCategoryIntelligence({
    date,
    collecting,
    categoryReport: reports.categoryReport,
    setAction,
    setError,
    refreshCollectionStatus
  });

  const competitors = useCompetitors({ date, setError });

  const keywords = useKeywords({
    date,
    collecting,
    setAction,
    setError,
    renderKeywordChart,
    loadCurrentView,
    collectAllCategories: (targetDate: string, confirmHistoricalDate: boolean) =>
      categoryApi.collectAllCategories({ date: targetDate, forceRefresh: true, confirmHistoricalDate }),
    refreshCollectionStatus
  });

  const notifications = useNotifications({ date, clearMessages, setAction, setError });

  const appViewLoaders: AppViewLoaders = {
    overview: async (signal?: AbortSignal) => {
      // `loadOverview()` resolves to the keyword list, but awaiting it inline made it
      // the first *array element*, so the other three loads did not even start until
      // it had finished — a full extra round trip on the app's first tab.
      const [keywordData] = await Promise.all([
        dashboard.loadOverview(),
        insightEventsStore.loadTopSummary(date.value, signal),
        overviewActivityStore.load(date.value, signal),
        reportsStore.loadArchive(date.value, signal)
      ]);
      await keywords.setKeywords(keywordData);
    },
    categories: category.loadCategories,
    keywords: keywords.loadKeywords,
    competitors: competitors.loadCompetitors,
    products: async () => {
      const { useProductStore } = await import("../stores/products.js");
      await useProductStore().fetchProducts(date.value);
    },
    inventory: async () => {
      const { useInventoryStore } = await import("../stores/inventory.js");
      await useInventoryStore().fetchPlans(date.value);
    },
    profit: async () => {
      const { useProfitStore } = await import("../stores/profit.js");
      await useProfitStore().fetchPlans(date.value);
    },
    "listing-health": async () => {
      const { useListingHealthStore } = await import("../stores/listingHealth.js");
      await useListingHealthStore().fetchItems(date.value);
    },
    ads: async () => {
      const { useAdsStore } = await import("../stores/ads.js");
      await useAdsStore().fetchSummary(date.value);
    },
    "review-voc": async () => {
      const { useReviewVocStore } = await import("../stores/reviewVoc.js");
      await useReviewVocStore().fetchSummaries(date.value);
    },
    "action-center": async (signal?: AbortSignal) => {
      await Promise.all([
        insightEventsStore.loadEvents(date.value, signal),
        insightEventsStore.loadReviewDueEvents(date.value, signal),
        insightEventsStore.loadWatchStates(signal)
      ]);
    },
    "agent-os": async (signal?: AbortSignal) => {
      const { useAgentOsStore } = await import("../stores/agentOs.js");
      await useAgentOsStore().fetchWorkspace(signal);
    },
    "ai-agents": async () => {
      const [{ useAiRunsStore }, { useAgentWorkspaceStore }] = await Promise.all([
        import("../stores/aiRuns.js"),
        import("../stores/agentWorkspace.js"),
      ]);
      await Promise.all([
        useAiRunsStore().fetchRuns(),
        useAgentWorkspaceStore().fetchWorkspace(),
      ]);
    },
    tasks: async () => {
      const { useTaskStore } = await import("../stores/tasks.js");
      await useTaskStore().fetchTasks();
    },
    promotions: async (signal?: AbortSignal) => {
      const { usePromotionStore } = await import("../stores/promotions.js");
      await usePromotionStore().fetchWorkspace(date.value, signal);
    },
    sops: async () => {
      const { useSopStore } = await import("../stores/sops.js");
      await useSopStore().fetchSops();
    },
    rules: async () => {
      const { useRulesStore } = await import("../stores/rules.js");
      await useRulesStore().fetchRules();
    },
    "data-sources": async () => {
      const { useDataSourcesStore } = await import("../stores/dataSources.js");
      await useDataSourcesStore().fetchSources();
    },
    alerts: dashboard.loadAlertsPage,
    reports: (signal?: AbortSignal) => reportsStore.loadWorkspace(date.value, reportPeriod.value, signal),
    notifications: notifications.loadNotifications,
    logs: async () => {
      const { useCollectorsStore } = await import("../stores/collectors.js");
      await useCollectorsStore().fetchCenter();
    }
  };

  async function loadAll() {
    clearViewCache();
    await loadCurrentView(true);
  }

  /**
   * Per-load AbortController. We replace this on every `loadCurrentView`
   * call, aborting any in-flight request left over from the previous tab or
   * date. Stores / loaders receive the new `signal` and forward it to fetch
   * so cancelled requests don't write stale state when they eventually return.
   *
   * `acquireLoadSignal` is exposed to `useAppViewEffects` so non-tab-change
   * triggers (selectedKeywordId, filter changes, polling) reuse the same
   * lifecycle — picking up the same signal that the next `loadCurrentView`
   * call will abort.
   */
  let loadSignalController: AbortController | null = null;

  const unregisterSessionBoundary = registerSessionBoundaryListener(() => {
    loadSignalController?.abort();
    loadSignalController = null;
    resetViewLoading();
    collecting.value = false;
    freshness.value = [];
    queueStats.value = null;
    workerStatus.value = null;
    freshnessUnavailable.value = false;
    queueStatusUnavailable.value = false;
    workerStatusUnavailable.value = false;
    freshnessLastSuccessAt.value = null;
    workerStatusLastSuccessAt.value = null;
    viewErrorMessage.value = "";
    notifications.notificationSchedules.value = [];
    notifications.notificationLogs.value = [];
    notifications.notificationForm.value = createNotificationForm();
    notifications.sendingScheduleId.value = null;
    clearMessages();
  });

  onUnmounted(unregisterSessionBoundary);

  function acquireLoadSignal(): AbortSignal | undefined {
    if (loadSignalController?.signal.aborted) return undefined;
    return loadSignalController?.signal;
  }

  async function loadCurrentView(force = false) {
    loadSignalController?.abort();
    const controller = new AbortController();
    loadSignalController = controller;
    resetViewLoading();
    const tabLoading = viewLoading[activeTab.value];
    tabLoading.value = force || !isAppViewCached(activeTab.value, date.value);
    errorMessage.value = "";
    viewErrorMessage.value = "";

    try {
      await Promise.all([
        loadAppView(activeTab.value, appViewLoaders, date.value, force, controller.signal),
        // Pull the view chunk while the data is in flight: the tab skeleton is
        // the only loading affordance, and it is dismissed as soon as the data
        // resolves. Without this the panel stays empty until the chunk has
        // been compiled/downloaded (Vite compiles views on demand in dev).
        // Errors are swallowed here — `defineAppView` owns the retry/reload UI.
        preloadAppView(activeTab.value).catch(() => undefined),
        loadFreshness(),
        pollCollectionStatus()
      ]);
    } catch (error) {
      // Swallow AbortError — the next load supersedes this one intentionally.
      if (error instanceof DOMException && error.name === "AbortError") return;
      const message = toErrorMessage(error);
      errorMessage.value = message;
      viewErrorMessage.value = message;
    } finally {
      if (loadSignalController === controller) {
        tabLoading.value = false;
      }
    }
  }

  function retryCurrentView(): Promise<void> {
    return loadCurrentView(true);
  }

  /**
   * Switch to Action Center and open the drawer for the given event's ASIN.
   * Used by Overview's "今日必看" panel.
   */
  async function openActionCenterForEvent(event: InsightEvent) {
    insightEventsStore.$patch({ selectedEvent: null });
    activeTab.value = "action-center";
    await insightEventsStore.loadEventDetail(event.id);
  }

  function openCompetitorInsights(asin?: string) {
    insightEventsStore.focusCompetitorInsights(date.value, asin);
    activeTab.value = "action-center";
  }

  async function generateDailyBrief() {
    try {
      await insightEventsStore.generateDailyBrief(date.value);
      setAction("AI Agent brief generated.");
    } catch (error) {
      setError(toErrorMessage(error));
    }
  }

  /**
   * Fetch the latest collection queue snapshot for the dashboard freshness badge.
   * Independent of the active tab — the badge should always reflect reality,
   * even before the user lands on a data tab. Errors are swallowed so a flaky
   * queue doesn't block the rest of the dashboard.
   */
  async function loadFreshness() {
    try {
      freshness.value = await collectApi.fetchFreshness();
      freshnessUnavailable.value = false;
      freshnessLastSuccessAt.value = new Date().toISOString();
    } catch {
      freshnessUnavailable.value = true;
    }
  }

  /**
   * Queue health snapshot for the topbar "pending/processing/oldest" badge.
   * Runs alongside `loadFreshness` on `loadAll` and silently no-ops on error
   * so a stalled queue can't break the rest of the UI.
   */
  async function loadQueueStats() {
    try {
      queueStats.value = await collectApi.fetchQueueStats();
      queueStatusUnavailable.value = false;
    } catch {
      queueStatusUnavailable.value = true;
    }
  }

  /**
   * Background Worker health snapshot — last heart-beat, uptime, current
   * job. Drives the topbar "online / stale / offline" dot. Like
   * `loadQueueStats`, this is unconditional on tab so a dead Worker is
   * visible from any view the moment the user opens the dashboard.
   */
  async function loadWorkerStatus() {
    try {
      workerStatus.value = await collectApi.fetchWorkerStatus();
      workerStatusUnavailable.value = false;
      workerStatusLastSuccessAt.value = new Date().toISOString();
    } catch {
      workerStatusUnavailable.value = true;
    }
  }

  /** Keep the topbar queue and Worker indicators on the same poll tick. */
  async function pollCollectionStatus() {
    await Promise.all([loadQueueStats(), loadWorkerStatus()]);
  }

  async function restartWorker() {
    try {
      await collectApi.restartWorker();
      await pollCollectionStatus();
    } catch (error) {
      setError(toErrorMessage(error));
    }
  }

  async function refreshCollectionStatus() {
    await pollCollectionStatus();
  }

  let syncingLocation = false;
  watch(activeTab, (tab) => {
    if (!syncingLocation) writeTabToLocation(tab, date.value);
  });
  watch(date, (value) => {
    if (!syncingLocation) writeDateToLocation(value);
  });

  if (typeof window !== "undefined") {
    window.addEventListener("hashchange", syncTabFromLocation);
    window.addEventListener("popstate", syncTabFromLocation);
    onUnmounted(() => {
      window.removeEventListener("hashchange", syncTabFromLocation);
      window.removeEventListener("popstate", syncTabFromLocation);
    });
  }

  function syncTabFromLocation() {
    const tab = currentTabFromLocation();
    const nextDate = currentDateFromLocation();
    if (tab === activeTab.value && nextDate === date.value) return;
    syncingLocation = true;
    activeTab.value = tab;
    date.value = nextDate;
    void nextTick(() => { syncingLocation = false; });
  }

  function toggleSidebar() {
    sidebarOpen.value = !sidebarOpen.value;
  }

  function closeSidebar() {
    sidebarOpen.value = false;
  }

  function handleOverviewSelectKeyword(id: number) {
    keywords.selectedKeywordId.value = id;
    activeTab.value = "keywords";
  }

  function handleKeywordChartReady(element: HTMLDivElement | null) {
    setChartElement(element);
    if (element) {
      keywords.renderCurrentKeywordChart().catch((error) => {
        errorMessage.value = toErrorMessage(error);
      });
    }
  }

  const {
    showAuthModal,
    mode,
    usernameInput,
    passwordInput,
    setupTokenInput,
    authError,
    submitting: authSubmitting,
    bootstrapStatusLoaded,
    bootstrapAvailable,
    setupTokenRequired,
    setupTokenConfigured,
    loadBootstrapStatus,
    handleUnauthorized,
    handleAuthSubmit,
    switchMode
  } = useAuthGuard(loadCurrentView);

  useAppViewEffects({
    canLoad: () => session.isAuthenticated,
    activeTab,
    date,
    categoriesLoading: viewLoading.categories,
    selectedKeywordId: keywords.selectedKeywordId,
    selectedCategoryId,
    competitorSourceFilter: competitors.competitorSourceFilter,
    competitorTierFilter: competitors.competitorTierFilter,
    acquireLoadSignal,
    loadCurrentView,
    loadKeywordDetail: keywords.loadDetail,
    loadCategoryDetail: category.loadCategoryDetail,
    loadCompetitors: competitors.loadCompetitors,
    loadCategories: category.loadCategories,
    resizeKeywordChart,
    disposeKeywordChart,
    handleUnauthorized,
    setError,
    setErrorMessage: (message) => {
      errorMessage.value = message;
    }
  });

  return {
    activeTab,
    sidebarOpen,
    date,
    reportPeriod,
    loading,
    activeViewLoading,
    viewErrorMessage,
    collecting,
    freshness,
    queueStats,
    workerStatus,
    freshnessUnavailable,
    queueStatusUnavailable,
    workerStatusUnavailable,
    freshnessLastSuccessAt,
    workerStatusLastSuccessAt,
    loadFreshness,
    loadQueueStats,
    // The topbar's 5 s poll refreshes both Worker and queue state.
    loadWorkerStatus: pollCollectionStatus,
    restartWorker,
    actionMessage,
    errorMessage,
    activeTabLabel,
    ...dashboard,
    loadPeriodInsightReport: (includeAiSummary = false) =>
      reportsStore.loadPeriodInsightReport(date.value, reportPeriod.value, includeAiSummary),
    setReportPeriod,
    topSummary: insightEventRefs.topSummary,
    topSummaryLoading: insightEventRefs.topSummaryLoading,
    dailyBrief: insightEventRefs.dailyBrief,
    dailyBriefLoading: insightEventRefs.dailyBriefLoading,
    ...overviewWorkflow,
    generateDailyBrief,
    openActionCenterForEvent,
    openCompetitorInsights,
    categories: categoryMonitors,
    loadCategories: category.loadCategories,
    loadCategoryDetail: category.loadCategoryDetail,
    runCategoryCollection: category.runCategoryCollection,
    createCategory: category.createCategory,
    toggleCategory: category.toggleCategory,
    ...competitors,
    ...keywords,
    ...notifications,
    loadAll,
    retryCurrentView,
    toggleSidebar,
    closeSidebar,
    handleOverviewSelectKeyword,
    handleKeywordChartReady,
    showAuthModal,
    mode,
    usernameInput,
    passwordInput,
    setupTokenInput,
    authError,
    authSubmitting,
    bootstrapStatusLoaded,
    bootstrapAvailable,
    setupTokenRequired,
    setupTokenConfigured,
    loadBootstrapStatus,
    handleAuthSubmit,
    switchMode
  };
}
