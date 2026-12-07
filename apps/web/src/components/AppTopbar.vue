<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { isoDate, type CollectionFreshness, type QueueStats, type WorkerStatus } from "@amazon-monitor/shared";
import { Activity, CalendarDays, LayoutPanelTop, Menu, Play, RefreshCw, Search } from "@lucide/vue";
import type { TabKey } from "../constants/tabs";
import { useWriteAccess } from "../composables/useWriteAccess";
import { useRoleAccess } from "../composables/useRoleAccess";
import { useVisibleTabs } from "../composables/useVisibleTabs";
import { confirmAction } from "../utils/confirm-action";
import FreshnessBadge from "./FreshnessBadge.vue";

const { canWrite } = useWriteAccess("manage_collection");
const { allowed: canRestartWorker } = useRoleAccess(["admin"]);
const { visibleTabs } = useVisibleTabs();
const workerRestarting = ref(false);

const props = defineProps<{
  loading: boolean;
  collecting: boolean;
  activeTabLabel: string;
  selectedDate: string;
  freshness: CollectionFreshness[];
  queueStats: QueueStats | null;
  workerStatus: WorkerStatus | null;
  freshnessUnavailable?: boolean;
  queueStatusUnavailable?: boolean;
  workerStatusUnavailable?: boolean;
  freshnessLastSuccessAt?: string | null;
  workerStatusLastSuccessAt?: string | null;
}>();

const emit = defineEmits<{
  (event: "toggle-sidebar"): void;
  (event: "update:selected-date", value: string): void;
  (event: "collect"): void;
  (event: "refresh"): void;
  (event: "restart-worker"): void;
  (event: "poll-worker-status"): void;
  (event: "navigate", value: TabKey): void;
}>();

const today = isoDate();
const pollingTimer = ref<number | null>(null);
/** Pending 120 ms "close the command menu after blur" timer (see closeCommandMenu). */
const commandCloseTimer = ref<number | null>(null);
const commandInput = ref<HTMLInputElement | null>(null);
const commandQuery = ref("");
const commandOpen = ref(false);
const commandActiveIndex = ref(0);
const filteredTabs = computed(() => {
  const query = commandQuery.value.trim().toLocaleLowerCase();
  if (!query) return visibleTabs.value.slice(0, 6);
  return visibleTabs.value
    .filter((tab) => tab.label.toLocaleLowerCase().includes(query) || tab.key.includes(query))
    .slice(0, 6);
});

onMounted(() => {
  emit("poll-worker-status");
  // 5s polling keeps Worker and queue badges aligned while the window is
  // visible; a hidden tab stops issuing requests entirely.
  pollingTimer.value = window.setInterval(() => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    emit("poll-worker-status");
  }, 5000);
  window.addEventListener("keydown", handleCommandShortcut);
});

onUnmounted(() => {
  if (pollingTimer.value !== null) window.clearInterval(pollingTimer.value);
  // A pending close must not touch refs after the topbar is gone.
  if (commandCloseTimer.value !== null) window.clearTimeout(commandCloseTimer.value);
  window.removeEventListener("keydown", handleCommandShortcut);
});

function handleCommandShortcut(event: KeyboardEvent) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === "k") {
    event.preventDefault();
    commandInput.value?.focus();
    commandOpen.value = true;
  }
}

function navigateTo(tab: TabKey) {
  emit("navigate", tab);
  commandQuery.value = "";
  commandOpen.value = false;
  commandActiveIndex.value = 0;
}

function moveCommand(offset: number) {
  const count = filteredTabs.value.length;
  if (count === 0) return;
  commandOpen.value = true;
  commandActiveIndex.value = (commandActiveIndex.value + offset + count) % count;
}

function activateCommand() {
  const tab = filteredTabs.value[commandActiveIndex.value];
  if (tab) navigateTo(tab.key);
}

function closeCommandMenu() {
  if (commandCloseTimer.value !== null) window.clearTimeout(commandCloseTimer.value);
  commandCloseTimer.value = window.setTimeout(() => {
    commandCloseTimer.value = null;
    commandOpen.value = false;
  }, 120);
}

async function requestWorkerRestart(): Promise<void> {
  if (workerIndicator.value?.label !== "Worker 离线" || !canRestartWorker.value || workerRestarting.value) return;
  workerRestarting.value = true;
  try {
    const confirmed = await confirmAction(
      "重启会中断当前在途任务，任务可能进入重试。新进程就绪前，队列仍可能显示等待。",
      { title: "确认重启 Worker", confirmLabel: "确认重启", cancelLabel: "取消" }
    );
    if (confirmed) emit("restart-worker");
  } finally {
    workerRestarting.value = false;
  }
}

/**
 * Human-readable summary of queue health. Returns null when no stats are
 * loaded yet so the badge hides itself instead of showing zeros.
 */
const queueSummary = computed(() => {
  if (props.queueStatusUnavailable) return "队列状态未知";
  const stats = props.queueStats;
  if (!stats) return props.collecting ? "采集启动中" : null;

  const pending = stats.pendingCount;
  const processing = stats.processingCount;
  const oldestMs = stats.oldestPendingAgeMs;

  let oldestLabel = "";
  if (oldestMs > 0) {
    if (oldestMs < 60_000) {
      oldestLabel = `${Math.max(1, Math.round(oldestMs / 1000))}s`;
    } else if (oldestMs < 3_600_000) {
      oldestLabel = `${Math.round(oldestMs / 60_000)}m`;
    } else {
      oldestLabel = `${(oldestMs / 3_600_000).toFixed(1)}h`;
    }
  }

  const parts: string[] = [];
  if (processing > 0) parts.push(`采集中 ${processing}`);
  if (pending > 0) parts.push(`待处理 ${pending}`);
  if ((stats.retryBackoffCount ?? 0) > 0) parts.push(`重试等待 ${stats.retryBackoffCount}`);
  if (oldestLabel) parts.push(`最老 ${oldestLabel}`);

  if (parts.length > 0) return parts.join("，");
  return props.collecting ? "采集启动中" : "队列空闲";
});

const hasActiveQueue = computed(() => {
  const stats = props.queueStats;
  return Boolean(stats && stats.pendingCount + stats.processingCount > 0);
});

const collectionInProgress = computed(() => props.collecting || hasActiveQueue.value);

const collectButtonLabel = computed(() => {
  if (props.collecting) return "采集启动中";
  if (hasActiveQueue.value) return "队列处理中";
  return "开始采集";
});

const collectButtonTitle = computed(() => {
  if (!canWrite.value) return "当前账号为只读角色";
  if (props.collecting) return "采集任务正在创建";
  if (hasActiveQueue.value) return "队列仍有待处理或执行中的任务，完成后再发起全量采集";
  return "运行全量采集";
});

const queueBadgeClass = computed(() => {
  if (props.queueStatusUnavailable) return "queue-badge is-busy";
  const stats = props.queueStats;
  if (!stats) return props.collecting ? "queue-badge is-active" : "queue-badge";
  if (stats.pendingCount > 5 || stats.oldestPendingAgeMs > 5 * 60_000) return "queue-badge is-busy";
  if (stats.processingCount > 0 || stats.pendingCount > 0 || props.collecting) return "queue-badge is-active";
  return "queue-badge";
});

const topbarStatus = computed(() => {
  if (props.queueStatusUnavailable && !props.collecting) {
    return { isLive: false, label: "状态未知" };
  }
  if (props.collecting) {
    return { isLive: true, label: "采集启动中" };
  }
  if ((props.queueStats?.processingCount ?? 0) > 0) {
    return { isLive: true, label: "后台采集中" };
  }
  if ((props.queueStats?.pendingCount ?? 0) > 0) {
    return { isLive: true, label: "队列待处理" };
  }
  if (props.loading) {
    return { isLive: true, label: "刷新中" };
  }
  return { isLive: false, label: "就绪" };
});

/**
 * Worker online dot — green when alive, yellow when stale, red when offline.
 * Returns null while the first fetch is in flight so the dot doesn't flash
 * red on every page load.
 *
 * The `tooltip` describes why the dot is the colour it is — useful when
 * "Worker 离线" appears, since the cause is rarely obvious (process died,
 * DB lock contention, etc).
 */
const workerIndicator = computed(() => {
  const status = props.workerStatus;
  if (props.workerStatusUnavailable) {
    return {
      className: "worker-dot is-stale",
      label: "Worker 状态未知",
      tooltip: `当前状态读取失败；最后成功检查：${props.workerStatusLastSuccessAt ?? "从未成功"}`
    };
  }
  if (!status) return null;

  if (status.alive) {
    return {
      className: "worker-dot is-alive",
      label: "Worker 在线",
      tooltip: status.lastJobId
        ? `Worker 在线 · 上次任务 #${status.lastJobId} ${status.lastStatus === "completed" ? "已完成" : status.lastStatus === "failed" ? "失败" : status.lastStatus}`
        : "Worker 在线 · 等待任务"
    };
  }
  if (status.stale) {
    return {
      className: "worker-dot is-stale",
      label: "Worker 延迟",
      tooltip: `Worker ${status.ageMs ? Math.round(status.ageMs / 1000) : "?"}s 未上报心跳`
    };
  }
  return {
    className: "worker-dot is-offline",
    label: "Worker 离线",
    tooltip: "Worker 进程离线，pending 任务不会自动执行，请检查 worker 日志"
  };
});
</script>

<template>
  <header class="topbar">
    <div class="topbar-context">
      <button class="icon-button topbar-toggle" type="button" aria-label="切换导航" @click="emit('toggle-sidebar')">
        <Menu :size="18" />
      </button>
      <span class="topbar-section">
        <LayoutPanelTop :size="15" />
        <span>{{ activeTabLabel }}</span>
      </span>
      <span class="topbar-divider" aria-hidden="true"></span>
      <h1>{{ activeTabLabel }}</h1>
      <div class="topbar-health-row">
        <FreshnessBadge :freshness="freshness" :unavailable="freshnessUnavailable" :last-success-at="freshnessLastSuccessAt" />
        <span v-if="queueSummary" :class="queueBadgeClass" :title="queueSummary">
          <Activity :size="13" />
          <span>{{ queueSummary }}</span>
        </span>
        <button
          v-if="workerIndicator"
          :class="workerIndicator.className"
          type="button"
          :title="canRestartWorker ? workerIndicator.tooltip : `${workerIndicator.tooltip}；仅管理员可重启`"
          :disabled="workerRestarting || (workerIndicator.label === 'Worker 离线' && !canRestartWorker)"
          @click="requestWorkerRestart"
        >
          <span class="worker-dot-pulse" aria-hidden="true"></span>
          <span>{{ workerIndicator.label }}</span>
        </button>
      </div>
    </div>

    <div class="global-command">
      <Search :size="16" aria-hidden="true" />
      <input
        ref="commandInput"
        v-model="commandQuery"
        type="search"
        placeholder="搜索页面、功能或工作流"
        aria-label="全局页面搜索"
        aria-controls="global-command-results"
        aria-autocomplete="list"
        role="combobox"
        :aria-expanded="commandOpen"
        :aria-activedescendant="commandOpen && filteredTabs[commandActiveIndex] ? `command-${filteredTabs[commandActiveIndex].key}` : undefined"
        @focus="commandOpen = true"
        @blur="closeCommandMenu"
        @input="commandActiveIndex = 0"
        @keydown.esc.prevent="commandOpen = false"
        @keydown.down.prevent="moveCommand(1)"
        @keydown.up.prevent="moveCommand(-1)"
        @keydown.enter.prevent="activateCommand"
      />
      <kbd>Ctrl K</kbd>
      <div v-if="commandOpen && filteredTabs.length" id="global-command-results" class="global-command-results" role="listbox">
        <button
          v-for="(tab, index) in filteredTabs"
          :id="`command-${tab.key}`"
          :key="tab.key"
          type="button"
          role="option"
          :aria-selected="index === commandActiveIndex"
          :class="{ 'is-active': index === commandActiveIndex }"
          @mousedown.prevent="navigateTo(tab.key)"
          @mousemove="commandActiveIndex = index"
        >
          <component :is="tab.icon" :size="16" />
          <span>{{ tab.label }}</span>
        </button>
      </div>
    </div>

    <div class="topbar-command-bar">
      <label class="topbar-date-control">
        <CalendarDays :size="15" />
        <span class="sr-only">数据日期</span>
        <input
          :value="selectedDate"
          type="date"
          :max="today"
          @input="emit('update:selected-date', ($event.target as HTMLInputElement).value)"
        />
      </label>
      <button class="icon-button topbar-refresh" type="button" :disabled="loading" title="刷新当前数据" aria-label="刷新当前数据" @click="emit('refresh')">
        <RefreshCw :size="16" :class="{ spinning: loading }" />
      </button>
      <button
        class="primary topbar-collect"
        type="button"
        :disabled="loading || collectionInProgress || !canWrite"
        :title="collectButtonTitle"
        @click="emit('collect')"
      >
        <Play v-if="!collectionInProgress" :size="15" />
        <RefreshCw v-else :size="15" class="spinning" />
        <span>{{ collectButtonLabel }}</span>
      </button>
      <span :class="['topbar-ready', { 'is-live': topbarStatus.isLive }]">{{ topbarStatus.label }}</span>
    </div>

  </header>
</template>
