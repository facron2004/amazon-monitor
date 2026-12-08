<script setup lang="ts">
import { computed, ref } from "vue";
import { storeToRefs } from "pinia";
import { ElButton, ElMessage } from "element-plus";
import { collectApi } from "../../api-collect";
import { useWriteAccess } from "../../composables/useWriteAccess";
import { useCollectorsStore } from "../../stores/collectors";
import { collectorPacerLabel, collectorTypeLabel, formatElapsedMs } from "../../utils/collector-display";
import { detailCooldownLabel, detailRetryFailureLabel, recentlyRecoveredStates } from "../../utils/detail-retry";
import { formatLocalDateTime } from "../../utils/formatters";

const store = useCollectorsStore();
const { detailRetries, browserPoolStats, detailCache } = storeToRefs(store);

const { canWrite } = useWriteAccess("manage_collection");
const releasingAsin = ref<string | null>(null);

const detailCacheHitRate = computed(() => {
  const cache = detailCache.value;
  if (!cache) return null;
  const total = cache.hits + cache.misses;
  return total > 0 ? Math.round((cache.hits / total) * 100) : null;
});
const detailCacheLowHit = computed(() => detailCacheHitRate.value !== null && detailCacheHitRate.value < 20);
const detailCacheTitle = computed(() => {
  const cache = detailCache.value;
  if (!cache) return undefined;
  const rate = (item: { hits: number; misses: number }) => {
    const total = item.hits + item.misses;
    return total > 0 ? `${Math.round((item.hits / total) * 100)}%` : "-";
  };
  return `关键词：命中 ${cache.bySource.keyword.hits} / 加载 ${cache.bySource.keyword.misses}（${rate(cache.bySource.keyword)}）；`
    + `类目：命中 ${cache.bySource.category.hits} / 加载 ${cache.bySource.category.misses}（${rate(cache.bySource.category)}）`;
});
const cooling = computed(() =>
  detailRetries.value.filter((state) => detailCooldownLabel(state) !== "可重试")
);
const recovered = computed(() => recentlyRecoveredStates(detailRetries.value));
const browserPoolSourceLabel = computed(() => {
  const stats = browserPoolStats.value;
  if (!stats) return "";
  const sourceText = stats.source === "worker_heartbeat"
    ? "Worker 快照"
    : stats.source === "local"
      ? "进程内存"
      : "";
  const timeText = stats.snapshotAt ? formatLocalDateTime(stats.snapshotAt) : "";
  if (sourceText && timeText) return `${sourceText}（${timeText}）`;
  return sourceText || (timeText ? `快照 ${timeText}` : "");
});
const proxyStats = computed(() => browserPoolStats.value?.proxy ?? null);
const proxyWarning = computed(() => {
  const proxy = proxyStats.value;
  if (!proxy) return false;
  return (
    proxy.exhaustedEvents > 0 ||
    proxy.dynamicApiFailureCount > 0 ||
    (proxy.configuredStaticProxies > 0 && proxy.activeStaticProxies === 0)
  );
});
const activeBreakers = computed(() =>
  (browserPoolStats.value?.breakers ?? []).filter((breaker) => breaker.pausedForMs > 0 || breaker.consecutiveBlocks > 0)
);
const activePacers = computed(() =>
  Object.entries(browserPoolStats.value?.pacers ?? {}).filter(
    ([, pacer]) => pacer.cooldownRemainingMs > 0 || pacer.consecutiveBlocks > 0
  )
);
const hasBreakerOrPacer = computed(
  () => browserPoolStats.value?.breakers !== undefined || browserPoolStats.value?.pacers !== undefined
);

async function releaseCooldown(state: { asin: string; marketplace: string }): Promise<void> {
  if (!canWrite.value) return;
  releasingAsin.value = state.asin;
  try {
    await collectApi.releaseDetailRetry(state.asin, state.marketplace);
    detailRetries.value = detailRetries.value.filter(
      (item) => !(item.asin === state.asin && item.marketplace === state.marketplace)
    );
    ElMessage.success(`${state.asin} 的详情页冷却已解除`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : "解除冷却失败");
  } finally {
    releasingAsin.value = null;
  }
}


</script>

<template>
  <section class="panel collector-table-panel">
    <header class="collector-section-head">
      <div>
        <p class="eyebrow">详情页冷却</p>
        <h3>详情页重试记忆</h3>
      </div>
      <span>{{ cooling.length }} 个 ASIN 冷却中</span>
    </header>
    <div v-if="cooling.length" class="table-wrap collector-table-wrap">
      <table>
        <thead>
          <tr><th>ASIN</th><th>站点</th><th>失败</th><th>冷却</th><th>最近错误</th><th v-if="canWrite">操作</th></tr>
        </thead>
        <tbody>
          <tr v-for="state in cooling" :key="`${state.marketplace}:${state.asin}`">
            <td><strong>{{ state.asin }}</strong></td>
            <td>{{ state.marketplace }}</td>
            <td>{{ detailRetryFailureLabel(state) }}</td>
            <td>{{ detailCooldownLabel(state) }}</td>
            <td class="collector-error-cell">
              <span :title="state.lastError ?? undefined">{{ state.lastError ?? "-" }}</span>
            </td>
            <td v-if="canWrite">
              <ElButton
                size="small"
                :loading="releasingAsin === state.asin"
                @click="releaseCooldown(state)"
              >解除</ElButton>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else class="empty-state collector-empty-state">
      <p>当前没有冷却中的详情页；连续失败的详情页会自动进入冷却，避免每次任务重复加载。</p>
    </div>
    <p v-if="detailCache" class="collector-browser-pool" :class="{ 'is-warning': detailCacheLowHit }" :title="detailCacheTitle">
      <small>
        详情缓存：命中 {{ detailCache.hits }} 次 / 加载 {{ detailCache.misses }} 次
        <template v-if="detailCache.hits + detailCache.misses > 0">
          （{{ Math.round((detailCache.hits / (detailCache.hits + detailCache.misses)) * 100) }}%）
        </template>
      </small>
    </p>
    <p v-if="browserPoolStats" class="collector-browser-pool">
      <small>
        浏览器池：启动 {{ browserPoolStats.launches }} 次 · 复用 {{ browserPoolStats.reuses }} 次 ·
        活跃租约 {{ browserPoolStats.activeLeases }} · 峰值并发 {{ browserPoolStats.concurrentPeak }} ·
        空闲关闭 {{ browserPoolStats.idleCloses }}<template v-if="browserPoolSourceLabel"> · {{ browserPoolSourceLabel }}</template>
      </small>
    </p>
    <div v-if="proxyStats" class="collector-runtime-strip" :class="{ 'is-warning': proxyWarning }">
      <span class="collector-runtime-title">代理池健康</span>
      <span class="collector-runtime-detail">
        静态代理 {{ proxyStats.activeStaticProxies }}/{{ proxyStats.configuredStaticProxies }} 可用<template v-if="typeof proxyStats.coolingDownStaticProxies === 'number'"> · 冷却 {{ proxyStats.coolingDownStaticProxies }}</template> ·
        动态 API {{ proxyStats.dynamicApiConfigured ? "已配置" : "未配置" }}（失败 {{ proxyStats.dynamicApiFailureCount }} 次） ·
        直连请求 {{ proxyStats.directConnectionRequests }} 次 ·
        耗尽事件 {{ proxyStats.exhaustedEvents }} 次 ·
        最近耗尽 {{ proxyStats.lastExhaustedAt ? formatLocalDateTime(proxyStats.lastExhaustedAt) : "无" }}
      </span>
      <span
        v-if="proxyStats.failClosed !== undefined"
        :class="['ap-pill', proxyStats.failClosed ? 'collector-pill--info' : 'collector-pill--neutral']"
      >{{ proxyStats.failClosed ? "耗尽阻断直连" : "耗尽允许直连" }}</span>
    </div>
    <div v-if="hasBreakerOrPacer" class="collector-runtime-strip">
      <span class="collector-runtime-title">熔断与限速</span>
      <div v-if="activeBreakers.length > 0 || activePacers.length > 0" class="collector-pill-list">
        <span
          v-for="breaker in activeBreakers"
          :key="`breaker-${breaker.taskType}-${breaker.marketplace}`"
          :class="['ap-pill', breaker.pausedForMs > 0 ? 'collector-pill--danger' : 'collector-pill--warning']"
          :title="breaker.pausedUntil ? `暂停至 ${formatLocalDateTime(breaker.pausedUntil)}` : undefined"
        >
          {{ breaker.pausedForMs > 0 ? "熔断" : "连阻预警" }} {{ collectorTypeLabel(breaker.taskType) }} · {{ breaker.marketplace }} · 连阻 {{ breaker.consecutiveBlocks }}<template v-if="breaker.pausedForMs > 0"> · 剩余 {{ formatElapsedMs(breaker.pausedForMs) }}</template>
        </span>
        <span
          v-for="[name, pacer] in activePacers"
          :key="`pacer-${name}`"
          :class="['ap-pill', pacer.cooldownRemainingMs > 0 ? 'collector-pill--warning' : 'collector-pill--info']"
          :title="`最小间隔 ${pacer.minIntervalMs}ms · 抖动 ${pacer.jitterMs}ms${typeof pacer.blockPenaltyMs === 'number' ? ` · 封锁惩罚 ${pacer.blockPenaltyMs}ms` : ''}`"
        >
          {{ collectorPacerLabel(name) }}<template v-if="pacer.cooldownRemainingMs > 0"> 冷却 {{ formatElapsedMs(pacer.cooldownRemainingMs) }}</template><template v-if="pacer.consecutiveBlocks > 0"> · 连阻 {{ pacer.consecutiveBlocks }}</template>
        </span>
      </div>
      <span v-else class="ap-pill collector-pill--healthy">熔断与限速正常（无激活冷却）</span>
    </div>
    <div v-if="recovered.length" class="collector-retry-recovered">
      <h4>近期恢复（7 天）</h4>
      <ul>
        <li v-for="state in recovered" :key="`recovered-${state.marketplace}:${state.asin}`">
          <strong>{{ state.asin }}</strong>
          <span>{{ state.marketplace }} · 恢复 {{ state.recoveredCount }} 次 · {{ formatLocalDateTime(state.lastRecoveredAt) }}</span>
        </li>
      </ul>
    </div>
  </section>
</template>

<style scoped>
.collector-runtime-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  margin-top: 8px;
  padding: 6px 10px;
  border: 1px solid var(--apple-separator);
  border-radius: var(--radius-control);
  background: var(--apple-canvas-sunken);
  font-size: var(--text-xs);
  color: var(--apple-label-secondary);
}

.collector-runtime-strip.is-warning {
  border-color: var(--apple-orange-border);
  background: var(--apple-orange-tint);
  color: var(--apple-orange-text);
}

.collector-runtime-title {
  font-weight: 600;
  color: var(--apple-label);
}

.collector-runtime-strip.is-warning .collector-runtime-title {
  color: var(--apple-orange-text);
}

.collector-runtime-detail {
  line-height: 1.4;
}

.collector-pill-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.collector-pill--danger {
  color: var(--apple-red-text);
  background: var(--apple-red-tint);
  border-color: var(--apple-red-border);
}

.collector-pill--warning {
  color: var(--apple-orange-text);
  background: var(--apple-orange-tint);
  border-color: var(--apple-orange-border);
}

.collector-pill--info {
  color: var(--color-info-text);
  background: var(--apple-blue-tint);
  border-color: var(--apple-blue-border);
}

.collector-pill--healthy {
  color: var(--apple-green-text);
  background: var(--apple-green-tint);
  border-color: var(--border-success);
}

.collector-pill--neutral {
  color: var(--apple-label-secondary);
  background: var(--apple-fill-tertiary);
  border-color: var(--apple-separator);
}
</style>
