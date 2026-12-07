<script setup lang="ts">
import { computed, ref } from "vue";
import { storeToRefs } from "pinia";
import { Calendar, Play, Settings, X } from "@lucide/vue";
import type { CategoryMonitor } from "@amazon-monitor/shared";
import { useCategoryStore } from "../../stores/category";
import { categoryLabel, statusText } from "../../utils/formatters";
import { useRoleAccess } from "../../composables/useRoleAccess";
import { useWriteAccess } from "../../composables/useWriteAccess";
import { useDialogA11y } from "../../composables/useDialogA11y";

interface Props {
  date: string;
  collecting: boolean;
  selectedCategoryId: number | null;
  selectedCategoryName: string;
  categoryDataIsFallback: boolean;
}

interface Emits {
  (e: "update:selected-category-id", id: number): void;
  (e: "run-category-collection", categoryId?: number): void;
  (e: "toggle-category", category: CategoryMonitor): void;
  (e: "create-category"): void;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();

const store = useCategoryStore();
const { categories, categoryForm } = storeToRefs(store);
const { allowed: canManageCategories } = useRoleAccess(["admin", "operator"]);
const { canWrite: canCollect } = useWriteAccess("manage_collection");
const managementOpen = ref(false);
const managementDialog = ref<HTMLElement | null>(null);

useDialogA11y({
  open: () => managementOpen.value,
  onClose: handleCloseManagement,
  containerRef: managementDialog,
  trapFocus: true
});

const enabledCount = computed(() => categories.value.filter((item) => item.status === "enabled").length);
const collectedTodayCount = computed(() => categories.value.filter((item) => item.todayStatus === "success").length);
const attentionCount = computed(() =>
  categories.value.filter((item) => item.todayStatus === "failed" || item.todayStatus === "pending").length
);

function handleCategoryChange(event: Event): void {
  const value = Number((event.target as HTMLSelectElement).value);
  if (Number.isFinite(value) && value > 0) {
    emit("update:selected-category-id", value);
  }
}

function handleCollect(): void {
  if (props.selectedCategoryId) {
    emit("run-category-collection", props.selectedCategoryId);
  }
}

function handleCollectAll(): void {
  // Undefined is the explicit "all enabled categories" action. Never reuse the
  // selected category here or a full refresh silently collects only one row.
  emit("run-category-collection", undefined);
}

function handleToggle(category: CategoryMonitor): void {
  emit("toggle-category", category);
}

function handleCloseManagement(): void {
  managementOpen.value = false;
}
</script>

<template>
  <header class="ap-toolbar category-header">
    <div class="category-header-title">
      <h1>类目情报</h1>
      <span class="category-header-subtitle">
        <span :class="['category-data-pill', { 'is-fallback': categoryDataIsFallback }]">
          <Calendar :size="13" />
          {{ props.date }}
        </span>
        <span v-if="categoryDataIsFallback" class="category-header-hint">所选日期暂无快照，展示最近一次成功采集。</span>
      </span>
    </div>

    <div class="category-header-controls">
      <label class="category-header-select">
        <select aria-label="选择类目" :value="props.selectedCategoryId ?? ''" @change="handleCategoryChange">
          <option value="" disabled>请选择类目</option>
          <option v-for="category in categories" :key="category.id" :value="category.id">
            {{ categoryLabel(category.name) }} · {{ category.marketplace }}
          </option>
        </select>
      </label>
      <button
        type="button"
        class="category-header-collect"
        :disabled="collecting || !props.selectedCategoryId || !canCollect"
        @click="handleCollect"
      >
        <Play :size="14" />
        <span>{{ collecting ? "采集中" : "采集" }}</span>
      </button>
      <button
        type="button"
        class="category-header-collect-all"
        :disabled="collecting || categories.length === 0 || !canCollect"
        title="触发全部类目采集"
        @click="handleCollectAll"
      >
        全量采集
      </button>
      <button
        type="button"
        class="category-header-manage"
        :aria-pressed="managementOpen"
        :disabled="!canManageCategories"
        title="管理类目"
        @click="managementOpen = true"
      >
        <Settings :size="14" />
        <span>管理</span>
      </button>
    </div>

    <Teleport to="body">
      <div v-if="managementOpen" class="category-manage-backdrop" @click="handleCloseManagement"></div>
      <section
        v-if="managementOpen"
        ref="managementDialog"
        class="category-manage-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="category-manage-title"
        tabindex="-1"
      >
        <header>
          <div>
            <strong id="category-manage-title">管理监控类目</strong>
            <small>添加新监控、启停现有监控</small>
          </div>
          <button type="button" class="icon-button" title="关闭" @click="handleCloseManagement">
            <X :size="16" />
          </button>
        </header>

        <div class="category-manage-summary">
          <article><span>启用</span><strong>{{ enabledCount }}</strong></article>
          <article><span>当日成功</span><strong>{{ collectedTodayCount }}</strong></article>
          <article><span>需关注</span><strong>{{ attentionCount }}</strong></article>
          <article><span>总数</span><strong>{{ categories.length }}</strong></article>
        </div>

        <form v-if="canManageCategories" class="category-manage-form" @submit.prevent="emit('create-category'); $event.preventDefault()">
          <label><span>类目名称</span><input v-model="categoryForm.name" placeholder="如 Ice Makers" aria-label="类目名称" required /></label>
          <label><span>Amazon 站点</span><input v-model="categoryForm.marketplace" placeholder="amazon.com" aria-label="Amazon 站点" required /></label>
          <label><span>Best Sellers 链接</span><input v-model="categoryForm.categoryUrl" type="url" placeholder="https://www.amazon.com/Best-Sellers/..." aria-label="Best Sellers 类目链接" required /></label>
          <label><span>类目路径（可选）</span><input v-model="categoryForm.categoryPath" placeholder="用于报告中的展示" aria-label="类目路径" /></label>
          <label><span>采集 Top N</span><input v-model.number="categoryForm.crawlTopN" type="number" min="1" max="500" aria-label="采集 Top N" /></label>
          <label><span>监控状态</span><select v-model="categoryForm.status" aria-label="新类目监控状态">
            <option value="enabled">启用</option>
            <option value="disabled">停用</option>
          </select></label>
          <button type="submit" class="primary compact">新增监控</button>
        </form>
        <p v-else class="category-access-note" role="status">当前角色仅可查看类目；新增和启停仅管理员与运营可用。</p>

        <div class="category-manage-list">
          <table>
            <thead>
              <tr>
                <th>类目</th>
                <th>状态</th>
                <th>当日</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="category in categories" :key="category.id">
                <td>
                  <strong>{{ categoryLabel(category.name) }}</strong>
                  <small>{{ category.marketplace }} · Top {{ category.crawlTopN }}</small>
                </td>
                <td>{{ statusText(category.status) }}</td>
                <td>{{ statusText(category.todayStatus) }}</td>
                <td>
                  <button type="button" class="link" :disabled="!canManageCategories" @click="handleToggle(category)">
                    {{ category.status === "enabled" ? "停用" : "启用" }}
                  </button>
                </td>
              </tr>
              <tr v-if="categories.length === 0">
                <td colspan="4" class="empty">暂无监控类目，先在下方表单添加。</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </Teleport>
  </header>
</template>

<style scoped>
.category-header {
  align-items: center;
  background: var(--bg-surface);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  justify-content: space-between;
  padding: 14px 18px;
}

.category-header-title {
  align-items: center;
  display: inline-flex;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}

.category-header-title h1 {
  font-size: 18px;
  margin: 0;
}

.category-header-subtitle {
  align-items: center;
  color: var(--text-muted);
  display: inline-flex;
  flex-wrap: wrap;
  font-size: 12.5px;
  gap: 8px;
}

.category-data-pill {
  align-items: center;
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--border-color);
  border-radius: 999px;
  color: var(--text-secondary);
  display: inline-flex;
  font-weight: 600;
  gap: 4px;
  padding: 3px 10px;
}

.category-data-pill.is-fallback {
  background: var(--apple-orange-tint);
  border-color: var(--apple-orange);
  color: var(--apple-orange-text);
}

.category-header-hint {
  color: var(--text-muted);
}

.category-header-controls {
  align-items: center;
  display: inline-flex;
  flex-wrap: wrap;
  gap: 8px;
}

.category-header-select select {
  background: var(--apple-canvas-raised);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  font: inherit;
  font-size: 13px;
  min-width: 220px;
  padding: 7px 10px;
}

.category-header-collect,
.category-header-collect-all,
.category-header-manage {
  align-items: center;
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  color: var(--text-secondary);
  cursor: pointer;
  display: inline-flex;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  gap: 5px;
  padding: 7px 12px;
}

.category-header-collect {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: var(--apple-canvas-raised);
}

.category-header-collect:disabled,
.category-header-collect-all:disabled,
.category-header-manage:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.category-header-collect:hover:not(:disabled) {
  filter: brightness(0.95);
}

.category-header-collect-all:hover:not(:disabled),
.category-header-manage:hover:not(:disabled) {
  background: var(--apple-canvas-sunken);
}

.category-header-manage[aria-pressed="true"] {
  background: var(--apple-blue-tint);
  border-color: var(--apple-blue);
  color: var(--apple-blue-active);
}

.category-manage-backdrop {
  background: var(--material-scrim);
  inset: 0;
  position: fixed;
  z-index: 50;
}

.category-manage-modal {
  background: var(--apple-canvas-raised);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  box-shadow: var(--material-scrim-shadow);
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-height: calc(100vh - 64px);
  max-width: 720px;
  overflow-y: auto;
  padding: 22px;
  position: fixed;
  right: 24px;
  top: 32px;
  width: calc(100vw - 48px);
  z-index: 51;
}

.category-manage-modal header {
  align-items: center;
  display: flex;
  justify-content: space-between;
}

.category-manage-modal header strong {
  display: block;
  font-size: 15px;
}

.category-manage-modal header small {
  color: var(--text-muted);
  font-size: 12px;
}

.category-manage-summary {
  display: grid;
  gap: 8px;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.category-manage-summary article {
  background: var(--apple-canvas-sunken);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 8px 10px;
}

.category-manage-summary span {
  color: var(--text-muted);
  display: block;
  font-size: 11.5px;
}

.category-manage-summary strong {
  color: var(--text-primary);
  display: block;
  font-size: 16px;
  margin-top: 2px;
}

.category-manage-form {
  display: grid;
  gap: 6px;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.category-manage-form input,
.category-manage-form select {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  font: inherit;
  font-size: 12.5px;
  padding: 6px 8px;
}

.category-manage-form label { color: var(--text-secondary); display: grid; font-size: 11px; gap: 4px; }
.category-access-note { color: var(--text-secondary); font-size: 12px; margin: 0; }

.category-manage-form button {
  grid-column: 1 / -1;
}

.category-manage-list {
  border: 1px solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
}

.category-manage-list table {
  width: 100%;
}

.category-manage-list th,
.category-manage-list td {
  font-size: 12px;
  padding: 8px 10px;
  text-align: left;
}

.category-manage-list th {
  background: var(--apple-canvas-sunken);
  color: var(--text-muted);
  font-weight: 600;
}

.category-manage-list tbody tr + tr {
  border-top: 1px solid var(--border-color);
}

.category-manage-list td small {
  color: var(--text-muted);
  display: block;
  font-size: 11px;
  margin-top: 2px;
}

.category-manage-list .empty {
  color: var(--text-muted);
  text-align: center;
}

.category-manage-list .link {
  background: transparent;
  border: none;
  color: var(--color-primary);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  padding: 0;
}

.primary.compact {
  background: var(--color-primary);
  border: 1px solid var(--color-primary);
  border-radius: 8px;
  color: var(--apple-canvas-raised);
  cursor: pointer;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  padding: 8px 14px;
}

.primary.compact:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.icon-button {
  background: transparent;
  border: 1px solid transparent;
  border-radius: 8px;
  color: inherit;
  cursor: pointer;
  padding: 6px;
}

.icon-button:hover {
  background: var(--apple-canvas-sunken);
}

@media (max-width: 760px) {
  .category-header {
    align-items: flex-start;
    flex-direction: column;
  }
  .category-header-controls {
    width: 100%;
  }
  .category-header-select select {
    min-width: 0;
    width: 100%;
  }
  .category-manage-form {
    grid-template-columns: 1fr;
  }
  .category-manage-summary {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

/* v4 density: the category header is one toolbar row, not a card. */
.category-header {
  align-items: center;
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--apple-separator);
  border-radius: 0;
  gap: 10px;
  padding: 0 2px 8px;
}

.category-header-title h1 {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.category-header-subtitle {
  font-size: var(--text-xs);
}

.category-data-pill {
  min-height: 20px;
  padding: 0 8px;
  font-size: 11px;
}

.category-header-select select {
  min-height: var(--density-control-h);
  min-width: 200px;
  padding: 0 8px;
  border-radius: var(--radius-control);
  font-size: var(--text-sm);
}

.category-header-collect,
.category-header-collect-all,
.category-header-manage {
  min-height: var(--density-button-h);
  padding: 0 10px;
  border-radius: var(--radius-control);
  font-size: var(--text-xs);
}

.category-manage-modal {
  padding: 16px;
  border-radius: var(--radius-panel);
}

.category-manage-list th,
.category-manage-list td {
  padding: 5px 10px;
}
</style>