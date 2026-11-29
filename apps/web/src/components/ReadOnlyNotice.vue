<script setup lang="ts">
import { LockKeyhole } from "@lucide/vue";
</script>

<template>
  <div class="readonly-notice" role="status">
    <LockKeyhole :size="14" aria-hidden="true" />
    <span>当前账号为只读角色，修改与执行操作已停用。</span>
  </div>
</template>

<style scoped>
.readonly-notice {
  align-items: center;
  background: var(--apple-canvas-raised);
  border: 1px solid var(--apple-label-secondary);
  border-radius: 6px;
  color: var(--apple-label);
  display: flex;
  font-size: 14px;
  font-weight: 600;
  gap: 7px;
  line-height: 1.45;
  padding: 8px 10px;
}
</style>
