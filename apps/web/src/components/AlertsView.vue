<script setup lang="ts">
import { computed, ref } from "vue";
import { storeToRefs } from "pinia";
import { CheckCircle2, ClipboardList, ExternalLink, Filter, FilterX } from "@lucide/vue";
import { ElButton, ElInput, ElOption, ElPagination, ElSelect } from "element-plus";
import type { AlertLog } from "@amazon-monitor/shared";
import { changeLabel, levelLabel, localizeGeneratedText, statusText } from "../utils/formatters";
import { useRoleAccess } from "../composables/useRoleAccess";
import { useAlertStore } from "../stores/alert";

const props = defineProps<{
  alerts: AlertLog[];
  date: string;
}>();

const emit = defineEmits<{
  (e: "update-alert", alert: AlertLog, status: AlertLog["status"]): void;
  (e: "open-asin", asin: string): void;
}>();

const { allowed: canManageAlerts } = useRoleAccess(["admin", "operator"]);
const store = useAlertStore();
const {
  alertsTotal,
  alertsLimit,
  alertsOffset,
  alertsPageCount,
  alertStatusFilter,
  alertLevelFilter,
  alertTypeFilter,
  alertKeywordFilter,
  alertAsinFilter,
  updatingAlertIds
} = storeToRefs(store);
const filterLoading = ref(false);
const filterError = ref("");
const currentPage = computed(() => Math.floor(alertsOffset.value / alertsLimit.value) + 1);

async function applyFilters(): Promise<void> {
  filterLoading.value = true;
  filterError.value = "";
  try {
    await store.applyAlertFilters(props.date, {
      status: alertStatusFilter.value,
      level: alertLevelFilter.value,
      alertType: alertTypeFilter.value.trim(),
      keyword: alertKeywordFilter.value.trim(),
      asin: alertAsinFilter.value.trim()
    });
  } catch (cause) {
    filterError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    filterLoading.value = false;
  }
}

async function clearFilters(): Promise<void> {
  alertStatusFilter.value = "";
  alertLevelFilter.value = "";
  alertTypeFilter.value = "";
  alertKeywordFilter.value = "";
  alertAsinFilter.value = "";
  await applyFilters();
}

async function changePage(page: number): Promise<void> {
  filterLoading.value = true;
  filterError.value = "";
  try {
    await store.goToAlertsPage(props.date, page);
  } catch (cause) {
    filterError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    filterLoading.value = false;
  }
}

function handleUpdateAlert(alert: AlertLog, status: AlertLog["status"]): void {
  if (!canManageAlerts.value || (alert.id && updatingAlertIds.value.includes(alert.id))) return;
  emit("update-alert", alert, status);
}
</script>

<template>
  <section class="view panel alerts-view">
    <div class="panel-head">
      <h2>预警中心</h2>
      <span>共 {{ alertsTotal }} 条 · 当前 {{ alerts.length }} 条</span>
    </div>
    <p v-if="!canManageAlerts" class="alert-access-note" role="status">当前角色仅可查看预警；处置状态仅管理员与运营可修改。</p>

    <form class="alert-filters" @submit.prevent="applyFilters">
      <ElSelect v-model="alertStatusFilter" clearable placeholder="全部状态" aria-label="预警状态筛选">
        <ElOption label="待处理" value="pending" /><ElOption label="已查看" value="viewed" /><ElOption label="已跟进" value="followed" /><ElOption label="已忽略" value="ignored" />
      </ElSelect>
      <ElSelect v-model="alertLevelFilter" clearable placeholder="全部级别" aria-label="预警级别筛选">
        <ElOption label="Critical" value="critical" /><ElOption label="High" value="high" /><ElOption label="Medium" value="medium" /><ElOption label="Low" value="low" />
      </ElSelect>
      <ElInput v-model="alertTypeFilter" clearable placeholder="预警类型" aria-label="预警类型" />
      <ElInput v-model="alertKeywordFilter" clearable placeholder="关键词" aria-label="按关键词筛选" />
      <ElInput v-model="alertAsinFilter" clearable placeholder="ASIN" aria-label="按 ASIN 筛选" />
      <ElButton type="primary" native-type="submit" :loading="filterLoading"><Filter :size="14" />筛选</ElButton>
      <ElButton title="清除筛选" aria-label="清除预警筛选" :disabled="filterLoading" @click="clearFilters"><FilterX :size="14" /></ElButton>
    </form>
    <p v-if="filterError" class="alert-filter-error" role="alert">{{ filterError }}</p>

    <div v-if="alerts.length === 0" class="empty-state">
      <p>当前条件下没有预警。可调整日期或清除筛选；新的异常变化会在采集后进入这里。</p>
    </div>
    <div v-else class="table-wrap">
      <table>
        <thead>
          <tr><th>级别</th><th>类型</th><th>关键词</th><th>ASIN</th><th>内容</th><th>状态</th><th>操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="alert in alerts" :key="alert.id">
            <td><span :class="['level', alert.alertLevel]">{{ levelLabel(alert.alertLevel) }}</span></td>
            <td>{{ changeLabel(alert.alertType) }}</td>
            <td>{{ alert.keyword }}</td>
            <td>{{ alert.asin }}</td>
            <td>{{ localizeGeneratedText(alert.alertContent) }}</td>
            <td>{{ statusText(alert.status) }}</td>
            <td class="row-actions">
              <ElButton v-if="alert.asin" text size="small" title="查看 ASIN 案卷" :aria-label="`查看 ${alert.asin} 案卷`" @click="emit('open-asin', alert.asin)"><ExternalLink :size="14" />案卷</ElButton>
              <button title="标记为已查看" type="button" :disabled="!canManageAlerts || (alert.id !== undefined && updatingAlertIds.includes(alert.id))" @click="handleUpdateAlert(alert, 'viewed')"><CheckCircle2 :size="16" /></button>
              <button title="标记为已跟进" type="button" :disabled="!canManageAlerts || (alert.id !== undefined && updatingAlertIds.includes(alert.id))" @click="handleUpdateAlert(alert, 'followed')"><ClipboardList :size="16" /></button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <footer v-if="alertsTotal > alertsLimit" class="alert-pagination">
      <span>第 {{ currentPage }} / {{ alertsPageCount }} 页</span>
      <ElPagination
        background
        layout="prev, pager, next"
        :current-page="currentPage"
        :page-size="alertsLimit"
        :total="alertsTotal"
        :page-count="alertsPageCount"
        :disabled="filterLoading"
        @current-change="changePage"
      />
    </footer>
  </section>
</template>

<style scoped>
.alerts-view { display: flex; flex-direction: column; gap: 10px; }
.alert-access-note { color: var(--apple-label-secondary); font-size: 12px; margin: 0; }
.alert-filters { display: flex; flex-wrap: wrap; gap: 6px; }
.alert-filters :deep(.el-select) { width: 120px; }
.alert-filters :deep(.el-input) { width: 150px; }
.alert-filter-error { color: var(--apple-red-text); font-size: 12px; margin: 0; }
.row-actions { align-items: center; display: flex; flex-wrap: nowrap; gap: 4px; }
.alert-pagination { align-items: center; display: flex; flex-wrap: wrap; gap: 10px; justify-content: space-between; }
.alert-pagination > span { color: var(--apple-label-secondary); font-size: 12px; }
</style>
