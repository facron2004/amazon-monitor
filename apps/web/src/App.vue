<script setup lang="ts">
import { onMounted, defineAsyncComponent, ref, watch } from "vue";
import Toast from "./components/Toast.vue";
import AuthModal from "./components/AuthModal.vue";
import AppSidebar from "./components/AppSidebar.vue";
import AppTopbar from "./components/AppTopbar.vue";
import AppViewState from "./components/AppViewState.vue";
import SessionGateState from "./components/SessionGateState.vue";
import { useToast } from "./composables/useToast";
import { tabs, type TabKey } from "./constants/tabs";
import { appViewModules } from "./composables/app-view-modules";
import { useAppController } from "./composables/useAppController";
import { useSessionStore } from "./stores/session";
import { defineAppView } from "./utils/asyncAppView";
import { useVisibleTabs } from "./composables/useVisibleTabs";

function viewLabel(tab: TabKey): string {
  return tabs.find((item) => item.key === tab)?.label ?? tab;
}

// Every view owns its chunk, loading skeleton, retry policy and error panel —
// see `defineAppView` for why the skeleton is not optional.
const OverviewView = defineAppView({ label: viewLabel("overview"), loader: appViewModules.overview });
const CategoriesView = defineAppView({ label: viewLabel("categories"), loader: appViewModules.categories });
const KeywordsView = defineAppView({ label: viewLabel("keywords"), loader: appViewModules.keywords });
const CompetitorsView = defineAppView({ label: viewLabel("competitors"), loader: appViewModules.competitors });
const ProductsView = defineAppView({ label: viewLabel("products"), loader: appViewModules.products });
const InventoryView = defineAppView({ label: viewLabel("inventory"), loader: appViewModules.inventory });
const ProfitView = defineAppView({ label: viewLabel("profit"), loader: appViewModules.profit });
const ListingHealthView = defineAppView({ label: viewLabel("listing-health"), loader: appViewModules["listing-health"] });
const AdsView = defineAppView({ label: viewLabel("ads"), loader: appViewModules.ads });
const ReviewVocView = defineAppView({ label: viewLabel("review-voc"), loader: appViewModules["review-voc"] });
const ActionCenterPanel = defineAppView({ label: viewLabel("action-center"), loader: appViewModules["action-center"] });
const AgentOsView = defineAppView({ label: viewLabel("agent-os"), loader: appViewModules["agent-os"] });
const AiAgentsView = defineAppView({ label: viewLabel("ai-agents"), loader: appViewModules["ai-agents"] });
const TasksView = defineAppView({ label: viewLabel("tasks"), loader: appViewModules.tasks });
const PromotionsView = defineAppView({ label: viewLabel("promotions"), loader: appViewModules.promotions });
const SopsView = defineAppView({ label: viewLabel("sops"), loader: appViewModules.sops });
const RulesView = defineAppView({ label: viewLabel("rules"), loader: appViewModules.rules });
const DataSourcesView = defineAppView({ label: viewLabel("data-sources"), loader: appViewModules["data-sources"] });
const AlertsView = defineAppView({ label: viewLabel("alerts"), loader: appViewModules.alerts });
const ReportsView = defineAppView({ label: viewLabel("reports"), loader: appViewModules.reports });
const NotificationsView = defineAppView({ label: viewLabel("notifications"), loader: appViewModules.notifications });
const CollectorsView = defineAppView({ label: viewLabel("logs"), loader: appViewModules.logs });

// Dialogs that pull Element Plus are loaded on demand: the entry chunk budget is
// 300 KB JS / 160 KB CSS and Element Plus alone would triple it.
const MonitoringSetupDialog = defineAsyncComponent(() => import("./components/MonitoringSetupDialog.vue"));

const session = useSessionStore();

const app = useAppController();
const { showToast } = useToast();
const monitoringSetupOpen = ref(false);
const { visibleTabs, canAccessTab } = useVisibleTabs();

const {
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
  loadWorkerStatus,
  restartWorker,
  summary,
  topSummary,
  topSummaryLoading,
  dailyBrief,
  dailyBriefLoading,
  dailyBriefFeedbackLoadingKey,
  overviewEventBusyId,
  dailyReportGenerating,
  dailyReportReady,
  generateDailyBrief,
  setDailyBriefActionFeedback,
  updateOverviewEventStatus,
  convertOverviewEventToTask,
  generateDailyReportFromOverview,
  activeTabLabel,
  alerts,
  loadPeriodInsightReport,
  setReportPeriod,
  pendingAlerts,
  highAlerts,
  updateAlert,
  runCategoryCollection,
  createCategory,
  toggleCategory,
  competitorFolders,
  competitors,
  competitorQuery,
  competitorSourceFilter,
  competitorTierFilter,
  competitorSort,
  watchStates,
  watchStateUpdatingAsin,
  selectedCompetitorKeywordId,
  productActivityCalendar,
  visibleCompetitors,
  selectedCompetitor,
  competitorKpis,
  competitorInsightSuggestion,
  toggleKeyCompetitor,
  setWatchState,
  selectCompetitorFolder,
  openCompetitorDrawer,
  closeCompetitorDrawer,
  openProductActivityCalendar,
  openAmazon,
  keywords,
  selectedKeywordId,
  keywordForm,
  selectedKeyword,
  topSnapshots,
  runCollection,
  createKeyword,
  toggleKeyword,
  updateKeywordPriority,
  deleteKeyword,
  notificationSchedules,
  notificationLogs,
  notificationForm,
  sendingScheduleId,
  createNotification,
  toggleNotification,
  removeNotification,
  sendNotificationNow,
  loadAll,
  retryCurrentView,
  toggleSidebar,
  closeSidebar,
  handleOverviewSelectKeyword,
  handleKeywordChartReady,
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
  switchMode,
  openActionCenterForEvent,
  openCompetitorInsights
} = app;

watch([activeTab, visibleTabs, () => session.isAuthenticated], ([tab, _visible, authenticated]) => {
  if (authenticated && !canAccessTab(tab)) activeTab.value = "overview";
});

async function restoreSession(): Promise<void> {
  const [restored] = await Promise.all([session.refreshMe(), loadBootstrapStatus()]);
  if (restored) await loadAll();
}

async function handleSetupSaved(count: number): Promise<void> {
  showToast(`${count} 个关键词已保存。`, "success");
  await loadAll();
}

async function handleSetupQueued(count: number): Promise<void> {
  showToast(`${count} 个采集任务已入队，将在后台执行。`, "success");
  monitoringSetupOpen.value = false;
  activeTab.value = "logs";
  await loadAll();
}

onMounted(async () => {
  await restoreSession();
});
</script>

<template>
  <Toast />
  <SessionGateState v-if="session.authState === 'checking'" state="checking" />
  <SessionGateState
    v-else-if="session.authState === 'unavailable'"
    state="unavailable"
    :error="session.error"
    :loading="session.loading"
    @retry="restoreSession"
  />
  <div v-else-if="!session.isAuthenticated" class="auth-screen">
    <AuthModal
      :visible="true"
      :mode="mode"
      :username-input="usernameInput"
      :password-input="passwordInput"
      :setup-token-input="setupTokenInput"
      :auth-error="authError"
      :loading="session.loading || authSubmitting"
      :registration-available="bootstrapStatusLoaded && bootstrapAvailable"
      :setup-token-required="setupTokenRequired"
      :setup-token-configured="setupTokenConfigured"
      @update:username-input="usernameInput = $event"
      @update:password-input="passwordInput = $event"
      @update:setup-token-input="setupTokenInput = $event"
      @submit="handleAuthSubmit"
      @switch-mode="switchMode"
    />
  </div>

  <div v-else class="shell">
    <button
      v-if="sidebarOpen"
      class="sidebar-backdrop"
      type="button"
      aria-label="关闭导航"
      @click="closeSidebar"
    ></button>

    <AppSidebar
      v-model:active-tab="activeTab"
      :is-open="sidebarOpen"
      @close="closeSidebar"
    />

    <main class="main">
      <AppTopbar
        :loading="loading"
        :collecting="collecting"
        :active-tab-label="activeTabLabel"
        :selected-date="date"
        :freshness="freshness"
        :queue-stats="queueStats"
        :worker-status="workerStatus"
        :freshness-unavailable="freshnessUnavailable"
        :queue-status-unavailable="queueStatusUnavailable"
        :worker-status-unavailable="workerStatusUnavailable"
        :freshness-last-success-at="freshnessLastSuccessAt"
        :worker-status-last-success-at="workerStatusLastSuccessAt"
        @toggle-sidebar="toggleSidebar"
        @update:selected-date="date = $event"
        @collect="runCollection()"
        @refresh="loadAll"
        @poll-worker-status="loadWorkerStatus"
        @restart-worker="restartWorker"
        @navigate="activeTab = $event"
      />

      <AppViewState
        :loading="activeViewLoading"
        :error="viewErrorMessage"
        :label="activeTabLabel"
        @retry="retryCurrentView"
      >
      <OverviewView
        v-if="activeTab === 'overview'"
        :summary="summary"
        :keywords="keywords"
        :high-alerts="highAlerts"
        :pending-alerts-count="pendingAlerts.length"
        :top-summary="topSummary"
        :top-summary-loading="topSummaryLoading"
        :daily-brief="dailyBrief"
        :daily-brief-loading="dailyBriefLoading"
        :daily-brief-feedback-loading-key="dailyBriefFeedbackLoadingKey"
        :event-busy-id="overviewEventBusyId"
        :daily-report-generating="dailyReportGenerating"
        :daily-report-ready="dailyReportReady"
        :worker-status="workerStatus"
        @open-monitoring-setup="monitoringSetupOpen = true"
        @update-alert="updateAlert"
        @select-keyword="handleOverviewSelectKeyword"
        @open-action-center="openActionCenterForEvent"
        @convert-event-to-task="convertOverviewEventToTask"
        @update-event-status="updateOverviewEventStatus"
        @generate-daily-brief="generateDailyBrief"
        @daily-brief-feedback="setDailyBriefActionFeedback"
        @generate-daily-report="generateDailyReportFromOverview"
      />
      <CategoriesView v-if="activeTab === 'categories'" :date="date" :collecting="collecting" @run-category-collection="runCategoryCollection" @toggle-category="toggleCategory" @create-category="createCategory" />
      <KeywordsView v-if="activeTab === 'keywords'" :keywords="keywords" :selected-keyword="selectedKeyword" :selected-keyword-id="selectedKeywordId" :top-snapshots="topSnapshots" :keyword-form="keywordForm" :collecting="collecting" @chart-ready="handleKeywordChartReady" @update:selected-keyword-id="selectedKeywordId = $event" @run-collection="runCollection" @create-keyword="createKeyword" @toggle-keyword="toggleKeyword" @update-keyword-priority="updateKeywordPriority" @delete-keyword="deleteKeyword" @open-monitoring-setup="monitoringSetupOpen = true" />
      <CompetitorsView v-if="activeTab === 'competitors'" :competitor-folders="competitorFolders" :visible-competitors="visibleCompetitors" :total-competitors="competitors.length" :competitor-query="competitorQuery" :competitor-source-filter="competitorSourceFilter" :competitor-tier-filter="competitorTierFilter" :competitor-sort="competitorSort" :watch-states="watchStates" :watch-state-updating-asin="watchStateUpdatingAsin" :selected-competitor-keyword-id="selectedCompetitorKeywordId" :selected-competitor="selectedCompetitor" :product-activity-calendar="productActivityCalendar" :competitor-kpis="competitorKpis" :competitor-insight-suggestion="competitorInsightSuggestion" @update:competitor-query="competitorQuery = $event" @update:competitor-source-filter="competitorSourceFilter = $event" @update:competitor-tier-filter="competitorTierFilter = $event" @update:competitor-sort="competitorSort = $event" @select-competitor-folder="selectCompetitorFolder" @open-competitor-drawer="openCompetitorDrawer" @close-competitor-drawer="closeCompetitorDrawer" @toggle-key-competitor="toggleKeyCompetitor" @set-watch-state="setWatchState" @open-product-activity-calendar="openProductActivityCalendar" @open-amazon="openAmazon" @open-competitor-insights="openCompetitorInsights" />
      <ProductsView v-if="activeTab === 'products'" :date="date" @navigate="activeTab = $event" />
      <InventoryView v-if="activeTab === 'inventory'" :date="date" />
      <ProfitView v-if="activeTab === 'profit'" :date="date" />
      <ListingHealthView v-if="activeTab === 'listing-health'" :date="date" />
      <AdsView v-if="activeTab === 'ads'" :date="date" />
      <ReviewVocView v-if="activeTab === 'review-voc'" :date="date" />
      <ActionCenterPanel v-if="activeTab === 'action-center'" :date="date" />
      <AgentOsView v-if="activeTab === 'agent-os'" />
      <AiAgentsView v-if="activeTab === 'ai-agents'" />
      <TasksView v-if="activeTab === 'tasks'" />
      <PromotionsView v-if="activeTab === 'promotions'" :date="date" />
      <SopsView v-if="activeTab === 'sops'" />
      <RulesView v-if="activeTab === 'rules'" :date="date" />
      <DataSourcesView v-if="activeTab === 'data-sources'" />
      <AlertsView v-if="activeTab === 'alerts'" :alerts="alerts" :date="date" @update-alert="updateAlert" @open-asin="openCompetitorInsights" />
      <ReportsView
        v-if="activeTab === 'reports'"
        :date="date"
        :period="reportPeriod"
        @update:period="setReportPeriod"
        @request-ai-summary="loadPeriodInsightReport(true)"
        @navigate="activeTab = $event"
      />
      <NotificationsView v-if="activeTab === 'notifications'" :notification-schedules="notificationSchedules" :notification-logs="notificationLogs" :notification-form="notificationForm" :sending-schedule-id="sendingScheduleId" @create-notification="createNotification" @toggle-notification="toggleNotification" @remove-notification="removeNotification" @send-notification-now="sendNotificationNow" />
      <CollectorsView v-if="activeTab === 'logs'" :date="date" />
      </AppViewState>
    </main>
    <MonitoringSetupDialog
      v-model="monitoringSetupOpen"
      :worker-status="workerStatus"
      @saved="handleSetupSaved"
      @queued="handleSetupQueued"
    />
  </div>
</template>
