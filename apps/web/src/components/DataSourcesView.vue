<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { storeToRefs } from "pinia";
import { ElButton, ElInput, ElMessage, ElOption, ElSelect } from "element-plus";
import { Plus, RefreshCw } from "@lucide/vue";
import {
  dataSourceStatusLabels,
  dataSourceStatuses,
  dataSourceTypeLabels,
  dataSourceTypes,
  type DataSourceConfig
} from "@amazon-monitor/shared";
import DataSourceDetail from "./data-sources/DataSourceDetail.vue";
import DataSourceDialog, { type DataSourceDialogPayload } from "./data-sources/DataSourceDialog.vue";
import DataSourceList from "./data-sources/DataSourceList.vue";
import { useDataSourcesStore } from "../stores/dataSources";
import { useWriteAccess } from "../composables/useWriteAccess";
import ReadOnlyNotice from "./ReadOnlyNotice.vue";
import StoreAccountsPanel from "./data-sources/StoreAccountsPanel.vue";

const store = useDataSourcesStore();
const { canWrite } = useWriteAccess("manage_data_sources");
const { canWrite: canCollect } = useWriteAccess("manage_collection");
const { sources, selectedSource, selectedId, sourceType, status, query, loading, saving, error } = storeToRefs(store);

const dialogOpen = ref(false);
const editingSource = ref<DataSourceConfig | null>(null);

const connectedCount = computed(() => sources.value.filter((item) => item.status === "connected").length);
const attentionCount = computed(() => sources.value.filter((item) => item.status === "attention" || item.syncStatus === "failed").length);
const apiCount = computed(() => sources.value.filter((item) => item.sourceType === "amazon_sp_api" || item.sourceType === "amazon_ads_api").length);

onMounted(async () => {
  await store.fetchSources();
});

async function refresh(): Promise<void> {
  await store.fetchSources();
}

function openCreate(): void {
  if (!canWrite.value) return;
  editingSource.value = null;
  dialogOpen.value = true;
}

function openEdit(source: DataSourceConfig): void {
  if (!canWrite.value) return;
  editingSource.value = source;
  dialogOpen.value = true;
}

async function saveSource(payload: DataSourceDialogPayload): Promise<void> {
  if (!canWrite.value) return;
  try {
    if (editingSource.value) {
      await store.updateSource(editingSource.value.id, payload);
      ElMessage.success("数据源已更新。");
    } else {
      await store.createSource(payload);
      ElMessage.success("数据源已创建。");
    }
    dialogOpen.value = false;
  } catch (err) {
    ElMessage.error((err as Error).message);
  }
}
</script>

<template>
  <section class="view data-sources-view">
    <header class="panel data-sources-toolbar">
      <div>
        <p class="eyebrow">数据源</p>
        <h2>数据源中心</h2>
        <span>集中管理 SP-API、Ads API、公开采集、CSV/XLSX 和 ERP/WMS 的连接与同步状态。</span>
      </div>
      <div class="data-sources-actions">
        <ElInput v-model="query" clearable placeholder="搜索数据源" style="width: 220px" @keyup.enter="refresh" />
        <ElSelect v-model="sourceType" placeholder="类型" aria-label="按类型筛选数据源" style="width: 170px" @change="refresh">
          <ElOption label="全部类型" value="all" />
          <ElOption v-for="type in dataSourceTypes" :key="type" :label="dataSourceTypeLabels[type]" :value="type" />
        </ElSelect>
        <ElSelect v-model="status" placeholder="状态" aria-label="按状态筛选数据源" style="width: 150px" @change="refresh">
          <ElOption label="全部状态" value="all" />
          <ElOption v-for="item in dataSourceStatuses" :key="item" :label="dataSourceStatusLabels[item]" :value="item" />
        </ElSelect>
        <ElButton :loading="loading" @click="refresh">
          <template #icon><RefreshCw :size="14" /></template>
          刷新
        </ElButton>
        <ElButton type="primary" :disabled="!canWrite" @click="openCreate">
          <template #icon><Plus :size="14" /></template>
          新增
        </ElButton>
      </div>
    </header>

    <ReadOnlyNotice v-if="!canWrite" />

    <StoreAccountsPanel />

    <div class="metrics data-source-metrics">
      <article class="metric">
        <span>数据源</span>
        <strong>{{ sources.length }}</strong>
      </article>
      <article class="metric review-metric">
        <span>已连接</span>
        <strong>{{ connectedCount }}</strong>
      </article>
      <article class="metric hot">
        <span>需关注</span>
        <strong>{{ attentionCount }}</strong>
      </article>
      <article class="metric">
        <span>API 连接数</span>
        <strong>{{ apiCount }}</strong>
      </article>
    </div>

    <p v-if="error" class="data-sources-error">{{ error }}</p>

    <div class="data-sources-layout">
      <DataSourceList
        :sources="sources"
        :selected-id="selectedId"
        :loading="loading"
        @select="store.selectSource($event.id)"
      />
      <DataSourceDetail :source="selectedSource" :can-edit="canWrite" :can-collect="canCollect" @edit="openEdit" />
    </div>

    <DataSourceDialog
      v-model:visible="dialogOpen"
      :source="editingSource"
      :saving="saving"
      @submit="saveSource"
    />
  </section>
</template>

<style src="../styles/data-sources.css"></style>
