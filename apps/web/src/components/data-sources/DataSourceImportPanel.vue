<script setup lang="ts">
import { computed, ref } from "vue";
import { storeToRefs } from "pinia";
import { CircleDollarSign, FileSpreadsheet, Upload, Warehouse } from "@lucide/vue";
import { ElButton, ElCheckbox, ElInput } from "element-plus";
import type { DataSourceConfig, DataSourceImportPayload } from "@amazon-monitor/shared";
import { useDataSourcesStore } from "../../stores/dataSources";

const props = defineProps<{
  source: DataSourceConfig;
  canRun?: boolean;
}>();

const store = useDataSourcesStore();
const { importingKind, lastImportKind, importResult, adsImportResult, costImportResult, inventoryImportResult, error } = storeToRefs(store);
const productInput = ref<HTMLInputElement | null>(null);
const adsInput = ref<HTMLInputElement | null>(null);
const costInput = ref<HTMLInputElement | null>(null);
const inventoryInput = ref<HTMLInputElement | null>(null);
const fileError = ref<string | null>(null);
const allowSpApiOverride = ref(false);
const overrideReason = ref("");
const restoreOnSpApiSuccess = ref(true);

type ImportKind = "products" | "ads" | "costs" | "inventory";

const result = computed(() => {
  if (lastImportKind.value === "products" && importResult.value?.source.id === props.source.id) {
    return {
      totalRows: importResult.value.totalRows,
      importedRows: importResult.value.importedRows,
      failedRows: importResult.value.failedRows,
      createdRows: importResult.value.createdProducts,
      updatedRows: importResult.value.updatedProducts,
      errors: importResult.value.errors,
      warnings: importResult.value.warnings
    };
  }
  if (lastImportKind.value === "ads" && adsImportResult.value?.source.id === props.source.id) {
    return {
      totalRows: adsImportResult.value.totalRows,
      importedRows: adsImportResult.value.importedRows,
      failedRows: adsImportResult.value.failedRows,
      createdRows: adsImportResult.value.createdMetrics,
      updatedRows: adsImportResult.value.updatedMetrics,
      errors: adsImportResult.value.errors,
      warnings: []
    };
  }
  if (lastImportKind.value === "costs" && costImportResult.value?.source.id === props.source.id) {
    return {
      totalRows: costImportResult.value.totalRows,
      importedRows: costImportResult.value.importedRows,
      failedRows: costImportResult.value.failedRows,
      createdRows: costImportResult.value.createdSettings,
      updatedRows: costImportResult.value.updatedSettings,
      errors: costImportResult.value.errors,
      warnings: []
    };
  }
  if (lastImportKind.value === "inventory" && inventoryImportResult.value?.source.id === props.source.id) {
    return {
      totalRows: inventoryImportResult.value.totalRows,
      importedRows: inventoryImportResult.value.importedRows,
      failedRows: inventoryImportResult.value.failedRows,
      createdRows: inventoryImportResult.value.createdSettings,
      updatedRows: inventoryImportResult.value.updatedSettings,
      errors: inventoryImportResult.value.errors,
      warnings: []
    };
  }
  return null;
});

function chooseFile(kind: ImportKind): void {
  const inputs = { products: productInput, ads: adsInput, costs: costInput, inventory: inventoryInput };
  inputs[kind].value?.click();
}

async function handleFile(event: Event, kind: ImportKind): Promise<void> {
  const target = event.target as HTMLInputElement;
  const file = target.files?.[0];
  target.value = "";
  if (!file) return;
  fileError.value = null;
  if (kind === "products" && allowSpApiOverride.value && !overrideReason.value.trim()) {
    fileError.value = "Enter an override reason before replacing SP-API sales fields.";
    return;
  }
  let payload: DataSourceImportPayload;
  try {
    payload = await filePayload(file);
  } catch (err) {
    fileError.value = (err as Error).message;
    return;
  }
  if (kind === "products" && allowSpApiOverride.value) {
    payload = {
      ...payload,
      policy: {
        allowSpApiOverride: true,
        overrideReason: overrideReason.value.trim(),
        restoreOnSpApiSuccess: restoreOnSpApiSuccess.value
      }
    };
  }
  const operations = {
    products: () => store.importProductsFile(props.source.id, payload),
    ads: () => store.importAdsFile(props.source.id, payload),
    costs: () => store.importCostsFile(props.source.id, payload),
    inventory: () => store.importInventoryFile(props.source.id, payload)
  };
  const operation = operations[kind]();
  await operation.catch(() => undefined);
}

async function filePayload(file: File): Promise<DataSourceImportPayload> {
  if (file.size > 5 * 1024 * 1024) throw new Error("Import files must not exceed 5 MB");
  if (file.name.toLowerCase().endsWith(".csv")) {
    return { format: "csv", content: await file.text() };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunkSize = 32_768;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return { format: "xlsx", contentBase64: btoa(binary), fileName: file.name };
}
</script>

<template>
  <section class="data-source-section data-source-import">
    <div class="data-source-import-title">
      <h3>文件导入</h3>
      <p>把源站报表接入对应的运营工作流。</p>
    </div>

    <article class="data-source-import-option">
      <div>
        <strong>商品运营</strong>
        <p>自营 SKU 身份、销售、流量、库存与每日健康指标。</p>
        <span>CSV/XLSX 必填字段：sku、asin、title、date<span v-if="!source.marketplace">, marketplace</span></span>
        <div class="data-source-import-policy">
          <ElCheckbox v-model="allowSpApiOverride" :disabled="!canRun || importingKind !== null">
            允许 SP-API 销售数据覆盖
          </ElCheckbox>
          <ElInput
            v-if="allowSpApiOverride"
            v-model="overrideReason"
            size="small"
            maxlength="500"
            show-word-limit
            placeholder="必填的审计原因"
            :disabled="!canRun || importingKind !== null"
          />
          <ElCheckbox v-if="allowSpApiOverride" v-model="restoreOnSpApiSuccess" :disabled="!canRun || importingKind !== null">
            在更新鲜的 SP-API 事实之后恢复字段
          </ElCheckbox>
          <small v-if="allowSpApiOverride" class="data-source-import-policy-help">
            在出现更新的成功 SP-API 事实前保留文件覆盖。
          </small>
        </div>
      </div>
      <ElButton
        type="primary"
        :loading="importingKind === 'products'"
        :disabled="!canRun || importingKind !== null"
        @click="chooseFile('products')"
      >
        <template #icon><Upload :size="14" /></template>
        导入商品
      </ElButton>
      <input
        ref="productInput"
        class="data-source-file-input"
        type="file"
        accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        @change="handleFile($event, 'products')"
      />
    </article>

    <article class="data-source-import-option">
      <div>
        <strong>库存与采购</strong>
        <p>生产与入仓前置期、在途库存、本地库存、MOQ 与预计到货。</p>
        <span>CSV/XLSX 必填字段：sku<span v-if="!source.marketplace">, marketplace</span>，并至少包含一个规划字段。</span>
      </div>
      <ElButton
        :loading="importingKind === 'inventory'"
        :disabled="!canRun || importingKind !== null"
        @click="chooseFile('inventory')"
      >
        <template #icon><Warehouse :size="14" /></template>
        导入库存
      </ElButton>
      <input
        ref="inventoryInput"
        class="data-source-file-input"
        type="file"
        accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        @change="handleFile($event, 'inventory')"
      />
    </article>

    <article class="data-source-import-option">
      <div>
        <strong>成本假设</strong>
        <p>采购、入仓、FBA、仓储、退货损耗、Deal 费与毛利安全线。</p>
        <span>CSV/XLSX 必填字段：sku<span v-if="!source.marketplace">, marketplace</span>，并至少包含一个成本字段。</span>
      </div>
      <ElButton
        :loading="importingKind === 'costs'"
        :disabled="!canRun || importingKind !== null"
        @click="chooseFile('costs')"
      >
        <template #icon><CircleDollarSign :size="14" /></template>
        导入成本
      </ElButton>
      <input
        ref="costInput"
        class="data-source-file-input"
        type="file"
        accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        @change="handleFile($event, 'costs')"
      />
    </article>

    <article class="data-source-import-option">
      <div>
        <strong>广告表现</strong>
        <p>广告活动、投放、流量、花费、销售、转化与效率指标。</p>
        <span>CSV/XLSX 必填：date、campaignId、campaignName。可选：sku、marketplace。</span>
      </div>
      <ElButton
        :loading="importingKind === 'ads'"
        :disabled="!canRun || importingKind !== null"
        @click="chooseFile('ads')"
      >
        <template #icon><FileSpreadsheet :size="14" /></template>
        导入广告
      </ElButton>
      <input
        ref="adsInput"
        class="data-source-file-input"
        type="file"
        accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        @change="handleFile($event, 'ads')"
      />
    </article>

    <div v-if="result" class="data-source-import-result">
      <div><span>行数</span><strong>{{ result.totalRows }}</strong></div>
      <div><span>已导入</span><strong>{{ result.importedRows }}</strong></div>
      <div><span>新建</span><strong>{{ result.createdRows }}</strong></div>
      <div><span>更新</span><strong>{{ result.updatedRows }}</strong></div>
      <div><span>失败</span><strong>{{ result.failedRows }}</strong></div>
    </div>
    <ul v-if="result?.errors.length" class="data-source-import-errors">
      <li v-for="item in result.errors" :key="`${item.row}-${item.message}`">
        Row {{ item.row }}: {{ item.message }}
      </li>
    </ul>
    <ul v-if="result?.warnings.length" class="data-source-import-warnings">
      <li v-for="item in result.warnings" :key="`${item.row}-${item.message}`">
        Row {{ item.row }}: {{ item.message }}
      </li>
    </ul>
    <p v-else-if="fileError || error" class="data-source-import-error">{{ fileError || error }}</p>
  </section>
</template>
