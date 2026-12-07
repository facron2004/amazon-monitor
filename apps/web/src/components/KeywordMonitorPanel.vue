<script setup lang="ts">
import { computed, ref } from "vue";
import { Play, Plus, RefreshCw, Trash2, X } from "@lucide/vue";
import type { KeywordMonitor } from "@amazon-monitor/shared";
import type { KeywordMonitorForm } from "../types/keyword-monitor";
import { statusText } from "../utils/formatters";
import { activateRowOnKey } from "../utils/interactive-row";
import { useRoleAccess } from "../composables/useRoleAccess";
import { useWriteAccess } from "../composables/useWriteAccess";
import { useDialogA11y } from "../composables/useDialogA11y";

interface Props {
  keywords: KeywordMonitor[];
  selectedKeywordId: number | null;
  keywordForm: KeywordMonitorForm;
  collecting: boolean;
}

interface Emits {
  (e: "update:selected-keyword-id", id: number): void;
  (e: "run-collection", keywordId?: number): void;
  (e: "create-keyword"): void;
  (e: "toggle-keyword", keyword: KeywordMonitor): void;
  (e: "update-keyword-priority", keyword: KeywordMonitor, priority: KeywordMonitor["priority"]): void;
  (e: "delete-keyword", keywordId: number): void;
  (e: "open-monitoring-setup"): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();
const { allowed: canManageKeywords } = useRoleAccess(["admin", "operator"]);
const { canWrite: canCollect } = useWriteAccess("manage_collection");

const pendingDeleteId = ref<number | null>(null);
const formOpen = ref(false);
const deleteDialog = ref<HTMLElement | null>(null);
const pendingDeleteLabel = computed(() => props.keywords.find((keyword) => keyword.id === pendingDeleteId.value)?.keyword ?? "");

useDialogA11y({
  open: () => pendingDeleteId.value !== null,
  onClose: closeDeleteConfirm,
  containerRef: deleteDialog,
  trapFocus: true
});

function openDeleteConfirm(keyword: KeywordMonitor): void {
  pendingDeleteId.value = keyword.id;
}

function closeDeleteConfirm(): void {
  pendingDeleteId.value = null;
}

function confirmDelete(): void {
  if (pendingDeleteId.value !== null) {
    emit("delete-keyword", pendingDeleteId.value);
  }
  closeDeleteConfirm();
}

function updatePriority(keyword: KeywordMonitor, event: Event): void {
  const priority = (event.target as HTMLSelectElement).value as KeywordMonitor["priority"];
  emit("update-keyword-priority", keyword, priority);
}
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <div class="panel-head-title">
        <h2>关键词监控</h2>
        <span>{{ keywords.length }} 个关键词</span>
      </div>
      <div class="panel-head-actions">
        <button class="compact" type="button" :disabled="!canManageKeywords" title="批量添加关键词与首轮采集" @click="emit('open-monitoring-setup')">
          <Plus :size="15" /><span>批量添加 / 上线向导</span>
        </button>
        <button
          class="compact"
          type="button"
          :aria-expanded="formOpen"
          aria-controls="keyword-create-form"
          :disabled="!canManageKeywords"
          :title="canManageKeywords ? '新增关键词' : '关键词配置仅管理员和运营可修改'"
          @click="formOpen = !formOpen"
        >
          <Plus :size="15" />
          <span>新增关键词</span>
        </button>
        <button class="primary compact" type="button" :disabled="!selectedKeywordId || collecting || !canCollect" :title="canCollect ? '采集当前关键词' : '当前角色无采集权限'" @click="emit('run-collection', selectedKeywordId ?? undefined)">
          <Play :size="16" />
          <span>采集当前关键词</span>
        </button>
      </div>
    </div>
    <p v-if="!canManageKeywords" class="keyword-access-note" role="status">当前角色可查看关键词；新增、删除、启停和优先级修改仅管理员与运营可用。</p>
    <div id="keyword-create-form" class="keyword-form-drawer" :class="{ 'is-open': formOpen && canManageKeywords }">
      <form v-if="canManageKeywords" class="keyword-form" @submit.prevent="emit('create-keyword')">
        <label><span>关键词</span><input v-model="keywordForm.keyword" aria-label="关键词" placeholder="如 ice maker" required /></label>
        <label><span>Amazon 站点</span><input v-model="keywordForm.marketplace" aria-label="Amazon 站点" placeholder="amazon.com" required /></label>
        <label><span>优先级</span><select v-model="keywordForm.priority" aria-label="关键词优先级">
          <option value="S">S 核心成交词</option>
          <option value="A">A 高流量词</option>
          <option value="B">B 长尾转化词</option>
          <option value="C">C 观察词</option>
        </select></label>
        <label><span>配送邮编</span><input v-model="keywordForm.zipCode" aria-label="配送邮编" placeholder="按站点填写" /></label>
        <label><span>类目标记</span><input v-model="keywordForm.categoryTag" aria-label="类目标记" placeholder="可选" /></label>
        <label><span>采集页数（1–10）</span><input v-model.number="keywordForm.crawlPages" type="number" min="1" max="10" aria-label="采集页数" /></label>
        <button type="submit">
          <Plus :size="15" />
          <span>新增</span>
        </button>
      </form>
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>关键词</th>
            <th>站点 / 邮编 / 分类</th>
            <th>优先级</th>
            <th>页数</th>
            <th>状态</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="keywords.length === 0">
            <td colspan="6" class="keyword-empty-state">
              <strong>尚未配置关键词</strong>
              <span>先添加监控关键词，再发起首轮基线采集；无历史数据时不会生成虚假趋势。</span>
              <button v-if="canManageKeywords" type="button" class="link" @click="formOpen = true">添加第一个关键词</button>
              <button v-if="canManageKeywords" type="button" class="link" @click="emit('open-monitoring-setup')">使用批量上线向导</button>
            </td>
          </tr>
          <tr v-for="keyword in keywords" :key="keyword.id" :class="{ selected: selectedKeywordId === keyword.id }">
            <!-- Focusable cell keeps its `cell` role; Enter/Space mirror click. -->
            <td
              class="clickable-cell"
              tabindex="0"
              @click="emit('update:selected-keyword-id', keyword.id)"
              @keydown="activateRowOnKey($event, () => emit('update:selected-keyword-id', keyword.id))"
            >{{ keyword.keyword }}</td>
            <td class="ap-cell--stack">
              <strong>{{ keyword.marketplace }}</strong>
              <small>{{ keyword.zipCode }} · {{ keyword.categoryTag || "未分组" }}</small>
            </td>
            <td>
              <select
                class="keyword-priority-select"
                :value="keyword.priority"
                :aria-label="`${keyword.keyword} 优先级`"
                :disabled="!canManageKeywords"
                @change="updatePriority(keyword, $event)"
              >
                <option value="S">S</option>
                <option value="A">A</option>
                <option value="B">B</option>
                <option value="C">C</option>
              </select>
            </td>
            <td class="ap-cell--num">{{ keyword.crawlPages }}</td>
            <td>{{ statusText(keyword.status) }}</td>
            <td class="row-actions">
              <button class="icon-button" :title="canManageKeywords ? (keyword.status === 'enabled' ? '停用监控' : '启用监控') : '当前角色无关键词配置权限'" type="button" :disabled="!canManageKeywords" @click="emit('toggle-keyword', keyword)">
                <RefreshCw :size="16" />
              </button>
              <button
                class="icon-button danger"
                title="删除关键词"
                type="button"
                :disabled="!canManageKeywords"
                @click="openDeleteConfirm(keyword)"
              >
                <Trash2 :size="16" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="pendingDeleteId !== null" class="confirm-backdrop" @click="closeDeleteConfirm">
      <div
        ref="deleteDialog"
        class="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="keyword-delete-title"
        aria-describedby="keyword-delete-copy"
        tabindex="-1"
        @click.stop
      >
        <h3 id="keyword-delete-title">删除关键词</h3>
        <p id="keyword-delete-copy">确定要删除关键词「{{ pendingDeleteLabel }}」吗？此操作不可撤销。</p>
        <div class="confirm-actions">
          <button type="button" @click="closeDeleteConfirm">
            <X :size="16" />
            <span>取消</span>
          </button>
          <button class="danger-solid" type="button" @click="confirmDelete">
            <Trash2 :size="16" />
            <span>确认删除</span>
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.row-actions {
  display: flex;
  gap: 4px;
}

.panel-head-title {
  align-items: baseline;
  display: flex;
  gap: 8px;
  min-width: 0;
}

.panel-head-actions {
  display: flex;
  gap: 6px;
}

/* The seven-field form stays out of the first screen; the table owns it. */
.keyword-form-drawer {
  display: none;
}

.keyword-form-drawer.is-open {
  display: block;
}

.keyword-form {
  margin-bottom: 8px;
}

.keyword-form label { color: var(--apple-label-secondary); display: grid; font-size: 11px; gap: 4px; }
.keyword-empty-state { padding: 24px 12px !important; text-align: center; }
.keyword-empty-state strong, .keyword-empty-state span { display: block; }
.keyword-empty-state span { color: var(--apple-label-secondary); font-size: 12px; margin: 6px 0; }
.keyword-empty-state .link { color: var(--apple-blue); cursor: pointer; margin: 0 6px; }

.keyword-access-note {
  color: var(--apple-label-secondary);
  font-size: 12px;
  margin: 0 0 8px;
}

.danger {
  color: var(--apple-red-text);
}

.confirm-backdrop {
  align-items: center;
  background: rgba(0, 0, 0, 0.32);
  display: flex;
  inset: 0;
  justify-content: center;
  position: fixed;
  z-index: 30;
}

.confirm-dialog {
  background: #ffffff;
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-xl);
  max-width: 360px;
  padding: 14px 16px;
  width: calc(100vw - 32px);
}

.confirm-dialog h3 {
  color: var(--apple-label);
  font-size: 14px;
  margin: 0;
}

.confirm-dialog p {
  color: var(--apple-label-secondary);
  line-height: 1.6;
  margin: 8px 0 0;
}

.confirm-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 14px;
}

.danger-solid {
  background: var(--apple-red-text);
  border-color: var(--apple-red-text);
  color: #ffffff;
}
</style>
