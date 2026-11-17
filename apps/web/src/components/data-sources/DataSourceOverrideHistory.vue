<script setup lang="ts">
import { computed, watch } from "vue";
import { storeToRefs } from "pinia";
import { RefreshCw } from "@lucide/vue";
import { ElButton, ElTag } from "element-plus";
import type { DataSourceOverrideField } from "@amazon-monitor/shared";
import { useDataSourcesStore } from "../../stores/dataSources";
import { dataSourceTimeText } from "./data-source-display";

const props = defineProps<{ sourceId: number }>();
const store = useDataSourcesStore();
const { overrideAudits, overrideAuditsSourceId } = storeToRefs(store);
const audits = computed(() => overrideAuditsSourceId.value === props.sourceId ? overrideAudits.value : []);

const fieldLabels: Record<DataSourceOverrideField, string> = {
  sessions: "会话数",
  pageViews: "浏览量",
  orders: "订单数",
  unitsSold: "销量",
  salesAmount: "销售额",
  buyBoxPercentage: "Buy Box 占比",
  conversionRate: "转化率"
};

watch(() => props.sourceId, (id) => void store.fetchOverrideAudits(id), { immediate: true });
</script>

<template>
  <section class="data-source-section data-source-overrides">
    <div class="data-source-runs__head">
      <div>
        <h3>数据源覆盖审计</h3>
        <p>对最新 SP-API 销售事实做的字段级覆盖。</p>
      </div>
      <ElButton circle text title="刷新覆盖审计" @click="store.fetchOverrideAudits(sourceId)">
        <RefreshCw :size="14" />
      </ElButton>
    </div>
    <p v-if="!audits.length" class="data-source-runs__empty">暂无显式的 SP-API 覆盖记录。</p>
    <div v-else class="data-source-runs__list">
      <article v-for="audit in audits" :key="audit.id" class="data-source-run">
        <div class="data-source-run__top">
          <div>
            <strong>{{ fieldLabels[audit.fieldName] }} · {{ audit.effectiveDate }}</strong>
            <span>{{ dataSourceTimeText(audit.createdAt) }} · {{ audit.overriddenByName }}</span>
          </div>
          <ElTag size="small" type="warning">覆盖</ElTag>
        </div>
        <div class="data-source-run__metrics">
          <span>{{ audit.previousDataSourceName }}: {{ audit.previousValue ?? "—" }}</span>
          <span>→ {{ audit.dataSourceName }}: {{ audit.newValue ?? "—" }}</span>
          <span>Automatic SP-API restore: {{ audit.restoreOnSpApiSuccess ? "Enabled" : "Not enabled" }}</span>
        </div>
        <p class="data-source-run__error">{{ audit.reason }}</p>
      </article>
    </div>
  </section>
</template>
