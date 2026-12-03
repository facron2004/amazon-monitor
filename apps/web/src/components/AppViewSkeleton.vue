<script setup lang="ts">
import { LoaderCircle } from "@lucide/vue";
</script>

<template>
  <section class="view-skeleton" role="status" aria-live="polite" aria-busy="true">
    <LoaderCircle class="view-skeleton__spinner" :size="18" aria-hidden="true" />
    <div class="view-skeleton__lines" aria-hidden="true">
      <span class="view-skeleton__line view-skeleton__line--title"></span>
      <span class="view-skeleton__line"></span>
      <span class="view-skeleton__line view-skeleton__line--short"></span>
    </div>
    <span class="view-skeleton__label">正在加载页面…</span>
  </section>
</template>

<style scoped>
.view-skeleton {
  align-items: center;
  background: var(--surface);
  border: 1px solid var(--border-color);
  border-radius: var(--radius-card);
  display: flex;
  gap: 12px;
  margin: 12px 14px;
  min-height: 56px;
  padding: 10px 12px;
}

.view-skeleton__spinner {
  animation: view-skeleton-spin 0.8s linear infinite;
  color: var(--color-primary);
  flex: 0 0 auto;
}

.view-skeleton__lines {
  display: grid;
  flex: 1 1 auto;
  gap: 6px;
  max-width: 420px;
  min-width: 0;
}

.view-skeleton__line {
  background: var(--apple-canvas-sunken);
  border-radius: 4px;
  display: block;
  height: 8px;
}

.view-skeleton__line--title {
  height: 10px;
  width: 46%;
}

.view-skeleton__line--short {
  width: 72%;
}

.view-skeleton__label {
  color: var(--text-muted);
  flex: 0 0 auto;
  font-size: 12px;
  margin-left: auto;
  white-space: nowrap;
}

@keyframes view-skeleton-spin {
  to { transform: rotate(360deg); }
}

@media (max-width: 640px) {
  .view-skeleton {
    margin: 12px;
  }

  .view-skeleton__label {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .view-skeleton__spinner {
    animation: none;
  }
}
</style>
