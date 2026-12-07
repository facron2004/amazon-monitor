<script setup lang="ts">
import type { KeywordMonitor } from "@amazon-monitor/shared";
import { statusText } from "../utils/formatters";
import { activateRowOnKey } from "../utils/interactive-row";

interface Props {
  keywords: KeywordMonitor[];
}

interface Emits {
  (e: "select-keyword", keywordId: number): void;
}

defineProps<Props>();
const emit = defineEmits<Emits>();
</script>

<template>
  <section class="panel keyword-panel">
    <div class="panel-head panel-head-split">
      <div>
        <h2>关键词监控健康度</h2>
        <span>{{ keywords.length }} 个关键词</span>
      </div>
      <p class="panel-caption">把健康度列表改成稳定的信息块，让状态扫描更快，也更适合横向对比。</p>
    </div>
    <div class="table-wrap keyword-table-wrap">
      <table class="keyword-health-table">
        <thead>
          <tr>
            <th>关键词</th>
            <th>状态</th>
          </tr>
        </thead>
        <tbody>
          <!-- Focusable row: Enter/Space select the keyword. Kept without a
               role override so the table keeps its row semantics. -->
          <tr
            v-for="keyword in keywords"
            :key="keyword.id"
            tabindex="0"
            @click="emit('select-keyword', keyword.id)"
            @keydown="activateRowOnKey($event, () => emit('select-keyword', keyword.id))"
          >
            <td class="ap-cell--stack">
              <strong>{{ keyword.keyword }}</strong>
              <small>{{ keyword.marketplace }} · {{ keyword.crawlPages }} 页</small>
            </td>
            <td class="keyword-health-status">
              <span :class="['status-dot', keyword.todayStatus]">{{ statusText(keyword.todayStatus) }}</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
