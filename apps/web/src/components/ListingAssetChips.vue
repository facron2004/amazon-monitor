<script setup lang="ts">
import { computed } from "vue";
import { listingAssetChips, presentListingAssetChips, type ListingAssetFlags } from "../utils/listing-assets";

interface Props {
  flags: ListingAssetFlags;
  /** Dense rows only show the assets the listing has; drawers show all three states. */
  compact?: boolean;
}

const props = withDefaults(defineProps<Props>(), { compact: false });

const chips = computed(() => (props.compact ? presentListingAssetChips(props.flags) : listingAssetChips(props.flags)));
</script>

<template>
  <div v-if="chips.length > 0" class="listing-assets">
    <span v-for="chip in chips" :key="chip.key" :class="['asset-chip', chip.state === 'on' ? 'is-on' : 'is-off']">
      {{ chip.label }}
    </span>
  </div>
</template>
