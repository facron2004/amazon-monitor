<script setup lang="ts">
import {
  defineAsyncComponent,
  defineComponent,
  h,
  onMounted,
  ref,
  type AsyncComponentLoader,
  type Component,
} from "vue";
import { RefreshCw, TriangleAlert } from "@lucide/vue";
import Toast from "./components/Toast.vue";
import AuthModal from "./components/AuthModal.vue";
import AppSidebar from "./components/AppSidebar.vue";
import AppTopbar from "./components/AppTopbar.vue";
import AppViewState from "./components/AppViewState.vue";
import { useAppController } from "./composables/useAppController";
import { useSessionStore } from "./stores/session";
import { createAsyncViewRetryPolicy } from "./utils/asyncViewRetry";

const viewModules = {
  overview: () => import("./components/OverviewView.vue"),
  categories: () => import("./components/CategoriesView.vue"),
  keywords: () => import("./components/KeywordsView.vue"),
  competitors: () => import("./components/CompetitorsView.vue"),
  products: () => import("./components/ProductsView.vue"),
  inventory: () => import("./components/InventoryView.vue"),
  profit: () => import("./components/ProfitView.vue"),
  "listing-health": () => import("./components/ListingHealthView.vue"),
  ads: () => import("./components/AdsView.vue"),
  "review-voc": () => import("./components/ReviewVocView.vue"),
  "action-center": () => import("./components/ActionCenterPanel.vue"),
  "agent-os": () => import("./components/AgentOsView.vue"),
  "ai-agents": () => import("./components/AiAgentsView.vue"),
  tasks: () => import("./components/TasksView.vue"),
  promotions: () => import("./components/PromotionsView.vue"),
  sops: () => import("./components/SopsView.vue"),
  rules: () => import("./components/RulesView.vue"),
  "data-sources": () => import("./components/DataSourcesView.vue"),
  alerts: () => import("./components/AlertsView.vue"),
  reports: () => import("./components/ReportsView.vue"),
  notifications: () => import("./components/NotificationsView.vue"),
  logs: () => import("./components/CollectorsView.vue")
} as const;

const asyncViewRetry = ref<(() => void) | null>(null);

const AsyncViewError = defineComponent({
  name: "AsyncViewError",
  props: {
    error: { type: Error, required: false },
  },
  setup(props) {
    function message(): string {
      return props.error instanceof Error && props.error.message
        ? props.error.message
        : "异步页面未能加载，请重新载入。";
    }
    return () => h("section", { class: "async-view-error", role: "alert" }, [
      h("span", { class: "async-view-error__icon", "aria-hidden": "true" }, [h(TriangleAlert, { size: 20 })]),
      h("div", [
        h("strong", "页面资源加载失败"),
        h("p", message()),
      ]),
      h("button", {
        type: "button",
        onClick: () => {
          if (asyncViewRetry.value) asyncViewRetry.value();
          else window.location.reload();
        },
      }, [h(RefreshCw, { size: 15, "aria-hidden": true }), " 重新加载"]),
    ]);
  },
});

function defineAppView<T extends Component>(loader: AsyncComponentLoader<T>) {
  // A stale module URL (HMR invalidation, dependency re-optimisation) keeps
  // failing no matter how often it is retried, so the policy hands out the
  // retry handler only once and then lets the panel fall back to a full
  // reload that rebuilds the module graph.
  const retryPolicy = createAsyncViewRetryPolicy();
  return defineAsyncComponent({
    loader: async () => {
      const component = await loader();
      retryPolicy.onSuccess();
      return component;
    },
    errorComponent: AsyncViewError,
    timeout: 15_000,
    onError(_error, retry, fail) {
      asyncViewRetry.value = retryPolicy.onFailure(() => {
        asyncViewRetry.value = null;
        retry();
      });
      fail();
    },
  });
}

const OverviewView = defineAppView(viewModules.overview);
const CategoriesView = defineAppView(viewModules.categories);
const KeywordsView = defineAppView(viewModules.keywords);
const CompetitorsView = defineAppView(viewModules.competitors);
const ProductsView = defineAppView(viewModules.products);
const InventoryView = defineAppView(viewModules.inventory);
const ProfitView = defineAppView(viewModules.profit);
const ListingHealthView = defineAppView(viewModules["listing-health"]);
const AdsView = defineAppView(viewModules.ads);
const ReviewVocView = defineAppView(viewModules["review-voc"]);
const ActionCenterPanel = defineAppView(viewModules["action-center"]);
const AgentOsView = defineAppView(viewModules["agent-os"]);
const AiAgentsView = defineAppView(viewModules["ai-agents"]);
const TasksView = defineAppView(viewModules.tasks);
const PromotionsView = defineAppView(viewModules.promotions);
const SopsView = defineAppView(viewModules.sops);
const RulesView = defineAppView(viewModules.rules);
const DataSourcesView = defineAppView(viewModules["data-sources"]);
const AlertsView = defineAppView(viewModules.alerts);
const ReportsView = defineAppView(viewModules.reports);
const NotificationsView = defineAppView(viewModules.notifications);
const CollectorsView = defineAppView(viewModules.logs);

const session = useSessionStore();

const app = useAppController();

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
  authError,
  handleAuthSubmit,
  switchMode,
  openActionCenterForEvent,
  openCompetitorInsights
} = app;

onMounted(async () => {
  await session.refreshMe();
  if (session.isAuthenticated) {
    await loadAll();
  }
});
</script>

<template>
  <Toast />
  <div v-if="!session.isAuthenticated" class="auth-screen">
    <AuthModal
      :visible="true"
      :mode="mode"
      :username-input="usernameInput"
      :password-input="passwordInput"
      :auth-error="authError"
      :loading="session.loading"
      @update:username-input="usernameInput = $event"
      @update:password-input="passwordInput = $event"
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
      <KeywordsView v-if="activeTab === 'keywords'" :keywords="keywords" :selected-keyword="selectedKeyword" :selected-keyword-id="selectedKeywordId" :top-snapshots="topSnapshots" :keyword-form="keywordForm" :collecting="collecting" @chart-ready="handleKeywordChartReady" @update:selected-keyword-id="selectedKeywordId = $event" @run-collection="runCollection" @create-keyword="createKeyword" @toggle-keyword="toggleKeyword" @update-keyword-priority="updateKeywordPriority" @delete-keyword="deleteKeyword" />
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
      <AlertsView v-if="activeTab === 'alerts'" :alerts="alerts" @update-alert="updateAlert" />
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
  </div>
</template>

<style>
.async-view-error {
  align-items: center;
  align-self: flex-start;
  background: var(--apple-red-tint);
  border: 1px solid var(--apple-red-tint);
  border-radius: 8px;
  display: flex;
  gap: 12px;
  margin: 18px 20px;
  max-width: 720px;
  padding: 14px 16px;
}

.async-view-error__icon {
  align-items: center;
  background: var(--apple-red-tint);
  border-radius: 50%;
  color: var(--apple-red-text);
  display: inline-flex;
  flex: 0 0 auto;
  height: 36px;
  justify-content: center;
  width: 36px;
}

.async-view-error div { flex: 1 1 auto; min-width: 0; }
.async-view-error strong { color: var(--apple-label); font-size: 13px; }
.async-view-error p {
  color: var(--apple-label-secondary);
  font-size: 12px;
  line-height: 1.45;
  margin: 3px 0 0;
  overflow-wrap: anywhere;
}
.async-view-error button {
  align-items: center;
  background: var(--apple-canvas-raised);
  border: 1px solid var(--apple-separator-opaque);
  border-radius: 7px;
  color: var(--apple-label);
  cursor: pointer;
  display: inline-flex;
  gap: 6px;
  min-height: 34px;
  padding: 0 12px;
}
</style>
