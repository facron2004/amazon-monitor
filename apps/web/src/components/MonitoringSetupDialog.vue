<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { ElButton, ElDialog, ElInput, ElOption, ElSelect } from "element-plus";
import { CheckCircle2, Play, Upload, XCircle } from "@lucide/vue";
import type { WorkerStatus } from "@amazon-monitor/shared";
import { keywordApi } from "../api-keywords";
import { parseKeywordBatch } from "../utils/keyword-bulk";
import { toErrorMessage } from "../utils/error-message";
import { useRoleAccess } from "../composables/useRoleAccess";
import { useWriteAccess } from "../composables/useWriteAccess";

const props = defineProps<{ workerStatus: WorkerStatus | null }>();
const open = defineModel<boolean>({ default: false });
const emit = defineEmits<{ saved: [count: number]; queued: [count: number] }>();
const { allowed: canManageKeywords } = useRoleAccess(["admin", "operator"]);
const { canWrite: canCollect } = useWriteAccess("manage_collection");
const form = reactive({ marketplace: "amazon.com", priority: "C", zipCode: "97201", crawlPages: 3 });
const source = ref("");
const saving = ref(false);
const queueing = ref(false);
const progress = ref({ done: 0, total: 0 });
const createdIds = ref<number[]>([]);
const results = ref<Array<{ line: number; keyword: string; message: string }>>([]);
const parsed = computed(() => parseKeywordBatch(source.value));
const workerReady = computed(() => props.workerStatus?.alive === true);

watch(open, (value) => {
  if (value) {
    results.value = [];
    createdIds.value = [];
    progress.value = { done: 0, total: 0 };
  }
});

function applyDefaults(): void {
  source.value = source.value.split(/\r?\n/).map((line, index) => {
    if (!line.trim() || (index === 0 && /^(keyword|关键词)$/i.test(line.trim().split(",")[0] ?? ""))) return line;
    const cells = line.split(",").map((cell) => cell.trim());
    if (cells.length > 1) return line;
    return [cells[0], form.marketplace, form.priority, form.zipCode, String(form.crawlPages)].join(",");
  }).join("\n");
}

async function saveKeywords(): Promise<void> {
  if (!canManageKeywords.value || saving.value) return;
  results.value = parsed.value.errors.map((error) => ({ ...error, keyword: `第 ${error.line} 行`, message: error.message }));
  const rows = parsed.value.rows;
  progress.value = { done: 0, total: rows.length };
  saving.value = true;
  let savedCount = 0;
  try {
    for (const row of rows) {
      try {
        const created = await keywordApi.createKeyword(row.input);
        createdIds.value.push(created.id);
        savedCount += 1;
      } catch (cause) {
        results.value.push({ line: row.line, keyword: String(row.input.keyword), message: toErrorMessage(cause) });
      } finally {
        progress.value.done += 1;
      }
    }
  } finally {
    saving.value = false;
  }
  if (savedCount > 0) emit("saved", savedCount);
}

async function queueCollection(): Promise<void> {
  if (!canCollect.value || queueing.value) return;
  queueing.value = true;
  try {
    const jobs = await keywordApi.collect({ date: new Date().toISOString().slice(0, 10), forceRefresh: true });
    const count = Array.isArray(jobs) ? jobs.length : 1;
    emit("queued", count);
  } catch (cause) {
    results.value.push({ line: 0, keyword: "首次采集", message: toErrorMessage(cause) });
  } finally {
    queueing.value = false;
  }
}
</script>

<template>
  <ElDialog v-model="open" title="监控上线向导" width="min(760px, calc(100vw - 32px))" destroy-on-close>
    <div class="setup-guide">
      <ol class="setup-guide__steps" aria-label="上线步骤">
        <li class="is-current"><strong>1</strong><span>检查 Worker</span></li>
        <li :class="{ 'is-current': workerReady }"><strong>2</strong><span>批量添加关键词</span></li>
        <li :class="{ 'is-current': createdIds.length > 0 }"><strong>3</strong><span>首轮基线采集</span></li>
      </ol>

      <section class="setup-guide__worker" :class="workerReady ? 'is-ready' : 'is-warning'">
        <CheckCircle2 v-if="workerReady" :size="18" aria-hidden="true" />
        <XCircle v-else :size="18" aria-hidden="true" />
        <div><strong>{{ workerReady ? "Worker 在线，可执行采集" : "Worker 尚未就绪" }}</strong><p>{{ workerReady ? "首轮任务将进入队列，可离开此窗口后在采集中心查看进度。" : "仍可先保存关键词；启动独立 Worker 后任务才会执行。" }}</p></div>
      </section>

      <section class="setup-guide__config" aria-label="关键词批量添加配置">
        <label>默认站点<ElSelect v-model="form.marketplace"><ElOption label="美国" value="amazon.com" /><ElOption label="英国" value="amazon.co.uk" /><ElOption label="德国" value="amazon.de" /><ElOption label="日本" value="amazon.co.jp" /></ElSelect></label>
        <label>默认优先级<ElSelect v-model="form.priority"><ElOption label="S 核心成交词" value="S" /><ElOption label="A 高流量词" value="A" /><ElOption label="B 长尾转化词" value="B" /><ElOption label="C 观察词" value="C" /></ElSelect></label>
        <label>默认邮编<ElInput v-model="form.zipCode" aria-label="默认配送邮编" /></label>
        <label>默认页数<ElInput v-model.number="form.crawlPages" type="number" min="1" max="10" aria-label="默认采集页数" /></label>
        <ElButton :disabled="!source.trim()" @click="applyDefaults">应用默认配置</ElButton>
      </section>

      <label class="setup-guide__input"><span>每行一个关键词，可选：关键词,站点,优先级,邮编,页数（单次最多 100 个）</span><ElInput v-model="source" type="textarea" :rows="8" placeholder="ice maker&#10;portable ice maker,amazon.com,S,97201,3" :disabled="saving" /></label>
      <p class="setup-guide__summary">将添加 {{ parsed.rows.length }} 个关键词{{ parsed.errors.length ? ` · ${parsed.errors.length} 行需修正` : "" }}</p>

      <div class="setup-guide__actions">
        <ElButton type="primary" :loading="saving" :disabled="!canManageKeywords || parsed.rows.length === 0 || parsed.errors.length > 0" @click="saveKeywords"><Upload :size="14" />{{ saving ? `正在保存 ${progress.done}/${progress.total}` : "保存关键词" }}</ElButton>
        <ElButton type="success" :loading="queueing" :disabled="!canCollect || saving" @click="queueCollection"><Play :size="14" />启动全部启用关键词采集</ElButton>
      </div>
      <p v-if="!canManageKeywords" class="setup-guide__error" role="status">当前角色无关键词配置权限，请联系管理员或运营。</p>
      <ul v-if="results.length" class="setup-guide__results" aria-label="导入失败明细"><li v-for="(result, index) in results" :key="`${result.line}-${index}`">{{ result.keyword }}：{{ result.message }}</li></ul>
      <p v-if="createdIds.length" class="setup-guide__success" role="status">已成功创建 {{ createdIds.length }} 个关键词。采集只报告入队，不代表已经完成。</p>
    </div>
  </ElDialog>
</template>

<style scoped>
.setup-guide { display: grid; gap: 14px; }
.setup-guide__steps { display: grid; gap: 8px; grid-template-columns: repeat(3, minmax(0, 1fr)); list-style: none; margin: 0; padding: 0; }
.setup-guide__steps li { align-items: center; color: var(--apple-label-secondary); display: flex; font-size: 12px; gap: 6px; }
.setup-guide__steps strong { align-items: center; background: var(--apple-canvas-sunken); border-radius: 50%; display: inline-flex; height: 24px; justify-content: center; width: 24px; }
.setup-guide__steps li.is-current { color: var(--apple-blue); }
.setup-guide__worker { align-items: flex-start; background: var(--apple-canvas-sunken); border: 1px solid var(--apple-separator); border-radius: var(--radius-panel); display: flex; gap: 10px; padding: 12px; }
.setup-guide__worker.is-ready { color: var(--apple-green-text); }
.setup-guide__worker.is-warning { color: var(--apple-orange-text); }
.setup-guide__worker p { color: var(--apple-label-secondary); font-size: 12px; margin: 4px 0 0; }
.setup-guide__config { display: grid; align-items: end; gap: 8px; grid-template-columns: repeat(4, minmax(0, 1fr)); }
.setup-guide__config label { color: var(--apple-label-secondary); display: grid; font-size: 12px; gap: 5px; }
.setup-guide__config > button { grid-column: 1 / -1; justify-self: start; }
.setup-guide__input { color: var(--apple-label-secondary); display: grid; font-size: 12px; gap: 6px; }
.setup-guide__summary { color: var(--apple-label-secondary); font-size: 12px; margin: 0; }
.setup-guide__actions { display: flex; flex-wrap: wrap; gap: 8px; }
.setup-guide__results { color: var(--apple-red-text); font-size: 12px; margin: 0; max-height: 160px; overflow: auto; padding-left: 18px; }
.setup-guide__success { color: var(--apple-green-text); font-size: 12px; margin: 0; }
.setup-guide__error { color: var(--apple-red-text); font-size: 12px; margin: 0; }
@media (max-width: 700px) { .setup-guide__steps, .setup-guide__config { grid-template-columns: 1fr 1fr; } }
</style>
