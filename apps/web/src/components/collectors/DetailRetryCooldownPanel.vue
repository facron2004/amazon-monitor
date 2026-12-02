<script setup lang="ts">
import { computed, ref } from "vue";
import { storeToRefs } from "pinia";
import { ElButton, ElMessage } from "element-plus";
import { collectApi } from "../../api-collect";
import { useWriteAccess } from "../../composables/useWriteAccess";
import { useCollectorsStore } from "../../stores/collectors";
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
        峰值并发 {{ browserPoolStats.concurrentPeak }} · 空闲关闭 {{ browserPoolStats.idleCloses }}
      </small>
    </p>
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
