<script setup lang="ts">
import { CloudOff, LoaderCircle, RefreshCw } from "@lucide/vue";

defineProps<{
  state: "checking" | "unavailable";
  error?: string | null;
  loading?: boolean;
}>();
const emit = defineEmits<{ retry: [] }>();
</script>

<template>
  <main class="session-gate">
    <section v-if="state === 'checking'" class="session-gate__card" role="status" aria-live="polite">
      <LoaderCircle class="session-gate__spinner" :size="24" aria-hidden="true" />
      <h1>正在检查登录状态</h1>
      <p>正在连接服务并恢复工作区，请稍候。</p>
    </section>
    <section v-else class="session-gate__card" role="alert">
      <CloudOff :size="28" aria-hidden="true" />
      <h1>暂时无法连接监控服务</h1>
      <p>{{ error || "服务暂不可用，请检查 API 与数据库状态后重试。" }}</p>
      <button class="primary" type="button" :disabled="loading" @click="emit('retry')">
        <RefreshCw :size="15" aria-hidden="true" />
        {{ loading ? "正在重试" : "重新连接" }}
      </button>
    </section>
  </main>
</template>

<style scoped>
.session-gate { align-items: center; background: var(--apple-canvas); display: flex; justify-content: center; min-height: 100vh; padding: 24px; }
.session-gate__card { align-items: center; background: var(--apple-canvas-raised); border: 1px solid var(--apple-separator); border-radius: var(--radius-card); display: flex; flex-direction: column; gap: 10px; max-width: 460px; padding: 32px; text-align: center; width: 100%; }
.session-gate__card h1 { color: var(--apple-label); font-size: 20px; margin: 0; }
.session-gate__card p { color: var(--apple-label-secondary); font-size: 13px; line-height: 1.6; margin: 0; overflow-wrap: anywhere; }
.session-gate__card button { align-items: center; display: inline-flex; gap: 6px; justify-content: center; margin-top: 6px; }
.session-gate__spinner { animation: session-gate-spin 0.8s linear infinite; color: var(--apple-blue); }
@keyframes session-gate-spin { to { transform: rotate(360deg); } }
</style>
