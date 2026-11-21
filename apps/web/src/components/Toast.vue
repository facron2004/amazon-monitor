<script setup lang="ts">
import { computed } from "vue";
import { useToast } from "../composables/useToast";

const { toasts } = useToast();

function liveText(type: "success" | "danger"): string {
  return toasts.value
    .filter((toast) => toast.type === type && !toast.fadingOut)
    .map((toast) => toast.message)
    .join("。");
}

const politeMessage = computed(() => liveText("success"));
const assertiveMessage = computed(() => liveText("danger"));
</script>

<template>
  <div class="toast-container">
    <div class="toast-live" aria-live="polite" aria-atomic="true">{{ politeMessage }}</div>
    <div class="toast-live" role="alert" aria-live="assertive" aria-atomic="true">{{ assertiveMessage }}</div>
    <div
      v-for="t in toasts"
      :key="t.id"
      :class="['toast', t.type, { 'fade-out': t.fadingOut }]"
      aria-hidden="true"
    >
      {{ t.message }}
    </div>
  </div>
</template>

<style scoped>
.toast-live {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
