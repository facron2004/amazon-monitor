<script setup lang="ts">
import type { InsightScoreLevel } from "@amazon-monitor/shared";

defineProps<{
  score: number;
  level: InsightScoreLevel;
  compact?: boolean;
}>();
</script>

<template>
  <span :class="['insight-score-badge', `insight-score-badge--${level.toLowerCase()}`, { 'insight-score-badge--compact': compact }]">
    <strong>{{ score }}</strong>
    <small>{{ level }}</small>
  </span>
</template>

<style scoped>
.insight-score-badge {
  align-items: center;
  aspect-ratio: 1;
  border-radius: 8px;
  display: inline-flex;
  flex-direction: column;
  justify-content: center;
  min-width: 54px;
  padding: 6px;
  border: 1px solid var(--apple-separator);
  background: var(--apple-canvas-sunken);
  color: var(--apple-label);
}

.insight-score-badge strong {
  font-size: 18px;
  line-height: 1;
}

.insight-score-badge small {
  font-size: 11px;
  margin-top: 3px;
}

.insight-score-badge--compact {
  width: auto;
  min-width: 0;
  height: 23px;
  aspect-ratio: auto;
  flex-direction: row;
  gap: 3px;
  padding: 0 6px;
  border-radius: 5px;
}

.insight-score-badge--compact strong {
  font-size: 11px;
}

.insight-score-badge--compact small {
  margin: 0;
  font-size: 9px;
}

.insight-score-badge--s {
  background: var(--apple-red-tint);
  border-color: var(--apple-red-tint);
  color: var(--apple-red-text);
}

.insight-score-badge--a {
  background: var(--apple-orange-tint);
  border-color: var(--apple-orange-tint);
  color: var(--apple-orange-text);
}

.insight-score-badge--b {
  background: var(--apple-green-tint);
  border-color: var(--apple-green-tint);
  color: var(--apple-green-text);
}
</style>
