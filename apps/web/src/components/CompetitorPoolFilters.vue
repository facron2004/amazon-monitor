<script setup lang="ts">
import { ref, watch } from "vue";
import { watchDebounced } from "@vueuse/core";
import { FolderOpen } from "@lucide/vue";
import { computed } from "vue";
import { storeToRefs } from "pinia";
import { useCompetitorStore } from "../stores/competitor";
import { competitorPricePresets } from "../utils/competitor-pool";
import type { CompetitorFolder } from "@amazon-monitor/shared";
import {
  competitorSortOptions,
  competitorSourceOptions,
  competitorTierOptions,
  type CompetitorSortMode,
  type CompetitorSourceFilter,
  type CompetitorTierFilter
} from "../constants/competitors";

interface Props {
  competitorFolders: CompetitorFolder[];
  visibleCompetitorCount: number;
  totalCompetitors: number;
  competitorQuery: string;
  competitorSourceFilter: CompetitorSourceFilter;
  competitorTierFilter: CompetitorTierFilter;
  competitorSort: CompetitorSortMode;
  selectedCompetitorKeywordId: number | null;
}

interface Emits {
  (e: "update:competitor-query", value: string): void;
  (e: "update:competitor-source-filter", value: CompetitorSourceFilter): void;
  (e: "update:competitor-tier-filter", value: CompetitorTierFilter): void;
  (e: "update:competitor-sort", value: CompetitorSortMode): void;
  (e: "select-competitor-folder", keywordId: number | null): void;
}

const competitorStore = useCompetitorStore();
const { competitorPriceMin, competitorPriceMax } = storeToRefs(competitorStore);

function setCompetitorPriceMin(raw: string): void {
  const parsed = raw.trim() === "" ? null : Number(raw);
  competitorPriceMin.value = parsed !== null && Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

const pricePresets = computed(() => competitorPricePresets(competitorStore.competitors));

function applyPricePreset(preset: "cheap" | "mid" | "premium"): void {
  const bands = pricePresets.value;
  if (preset === "cheap") {
    competitorPriceMin.value = null;
    competitorPriceMax.value = bands.cheapMax;
  } else if (preset === "mid") {
    competitorPriceMin.value = bands.midMin;
    competitorPriceMax.value = bands.midMax;
  } else {
    competitorPriceMin.value = bands.premiumMin;
    competitorPriceMax.value = null;
  }
}

function setCompetitorPriceMax(raw: string): void {
  const parsed = raw.trim() === "" ? null : Number(raw);
  competitorPriceMax.value = parsed !== null && Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

const props = defineProps<Props>();
const emit = defineEmits<Emits>();

// The pool table renders ~1300 rows; writing the filter on every keystroke re-renders all of it.
const queryInput = ref(props.competitorQuery);
watch(
  () => props.competitorQuery,
  (value) => {
    if (value !== queryInput.value) queryInput.value = value;
  }
);
watchDebounced(queryInput, (value) => emit("update:competitor-query", value.trim()), { debounce: 250 });
</script>

<template>
  <div>
    <div class="panel-head">
      <h2>竞品池</h2>
      <span>{{ visibleCompetitorCount }} / {{ totalCompetitors }} ASIN</span>
    </div>

    <div class="panel-controls competitor-controls">
      <input v-model="queryInput" placeholder="筛选 ASIN / 标题 / 品牌 / 入池原因" />
      <select :value="competitorSourceFilter" aria-label="按竞品来源筛选" @change="emit('update:competitor-source-filter', ($event.target as HTMLSelectElement).value as CompetitorSourceFilter)">
        <option v-for="option in competitorSourceOptions" :key="option.value" :value="option.value">
          {{ option.label }}
        </option>
      </select>
      <select :value="competitorTierFilter" aria-label="按竞品分层筛选" @change="emit('update:competitor-tier-filter', ($event.target as HTMLSelectElement).value as CompetitorTierFilter)">
        <option v-for="option in competitorTierOptions" :key="option.value" :value="option.value">
          {{ option.label }}
        </option>
      </select>
      <select :value="competitorSort" aria-label="竞品排序方式" @change="emit('update:competitor-sort', ($event.target as HTMLSelectElement).value as CompetitorSortMode)">
        <option v-for="option in competitorSortOptions" :key="option.value" :value="option.value">
          {{ option.label }}
        </option>
      </select>
      <input
        :value="competitorPriceMin ?? ''"
        type="number"
        inputmode="decimal"
        min="0"
        step="0.01"
        placeholder="最低价"
        aria-label="按最低价筛选竞品"
        class="competitor-price-input"
        @input="setCompetitorPriceMin(($event.target as HTMLInputElement).value)"
      />
      <input
        :value="competitorPriceMax ?? ''"
        type="number"
        inputmode="decimal"
        min="0"
        step="0.01"
        placeholder="最高价"
        aria-label="按最高价筛选竞品"
        class="competitor-price-input"
        @input="setCompetitorPriceMax(($event.target as HTMLInputElement).value)"
      />
      <div class="competitor-price-presets" role="group" aria-label="价格带快捷筛选">
        <button type="button" :disabled="pricePresets.cheapMax === null" @click="applyPricePreset('cheap')">低价</button>
        <button type="button" :disabled="pricePresets.midMin === null" @click="applyPricePreset('mid')">中间价位</button>
        <button type="button" :disabled="pricePresets.premiumMin === null" @click="applyPricePreset('premium')">高价</button>
      </div>
    </div>

    <div class="folder-strip">
      <button :class="{ active: selectedCompetitorKeywordId === null }" type="button" @click="emit('select-competitor-folder', null)">
        <FolderOpen :size="16" />
        <span>全部关键词</span>
      </button>
      <button
        v-for="folder in competitorFolders"
        :key="folder.keywordId"
        :class="{ active: selectedCompetitorKeywordId === folder.keywordId }"
        type="button"
        @click="emit('select-competitor-folder', folder.keywordId)"
      >
        <FolderOpen :size="16" />
        <span>{{ folder.keyword }}</span>
        <strong>{{ folder.competitorCount }}</strong>
      </button>
    </div>
  </div>
</template>
