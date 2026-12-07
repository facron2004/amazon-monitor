import { defineStore } from "pinia";
import { computed, ref } from "vue";
import type { InventoryPlanLevel, InventoryReplenishmentPlan } from "@amazon-monitor/shared";
import { inventoryApi, type InventorySettingPayload } from "../api-inventory";
import { createResponseSequence } from "../utils/latest-response";

export const useInventoryStore = defineStore("inventory", () => {
  const listSequence = createResponseSequence();
  const plans = ref<InventoryReplenishmentPlan[]>([]);
  const selectedProductId = ref<number | null>(null);
  const loading = ref(false);
  const saving = ref(false);
  const creatingTaskProductId = ref<number | null>(null);
  const taskIdsByProductId = ref<Record<number, number>>({});
  const error = ref<string | null>(null);
  const query = ref("");
  const level = ref<InventoryPlanLevel | "">("");

  const selectedPlan = computed(
    () => plans.value.find((plan) => plan.productId === selectedProductId.value) ?? plans.value[0] ?? null
  );

  async function fetchPlans(date: string): Promise<void> {
    const token = listSequence.begin();
    loading.value = true;
    error.value = null;
    try {
      const rows = await inventoryApi.listPlans({
        date,
        q: query.value,
        level: level.value || undefined,
        limit: 100
      });
      // Drop a superseded response: it belongs to an earlier date/filter and
      // would replace the rows the operator is looking at right now.
      if (!listSequence.isCurrent(token)) return;
      plans.value = rows;
      if (selectedProductId.value === null && plans.value.length > 0) {
        selectedProductId.value = plans.value[0].productId;
      }
      if (selectedProductId.value !== null && !plans.value.some((plan) => plan.productId === selectedProductId.value)) {
        selectedProductId.value = plans.value[0]?.productId ?? null;
      }
    } catch (err) {
      if (!listSequence.isCurrent(token)) return;
      error.value = (err as Error).message;
    } finally {
      if (listSequence.isCurrent(token)) loading.value = false;
    }
  }

  async function saveSetting(productId: number, payload: InventorySettingPayload, date: string): Promise<void> {
    saving.value = true;
    error.value = null;
    try {
      await inventoryApi.upsertSetting(productId, payload);
      selectedProductId.value = productId;
      await fetchPlans(date);
    } catch (err) {
      error.value = (err as Error).message;
      throw err;
    } finally {
      saving.value = false;
    }
  }

  async function createPlanTask(productId: number, date: string): Promise<{ created: boolean; taskId: number }> {
    creatingTaskProductId.value = productId;
    error.value = null;
    try {
      const result = await inventoryApi.createTask(productId, date);
      taskIdsByProductId.value = {
        ...taskIdsByProductId.value,
        [productId]: result.task.id
      };
      return { created: result.created, taskId: result.task.id };
    } catch (err) {
      error.value = (err as Error).message;
      throw err;
    } finally {
      creatingTaskProductId.value = null;
    }
  }

  function selectProduct(productId: number): void {
    selectedProductId.value = productId;
  }

  return {
    plans,
    selectedProductId,
    selectedPlan,
    loading,
    saving,
    creatingTaskProductId,
    taskIdsByProductId,
    error,
    query,
    level,
    fetchPlans,
    saveSetting,
    createPlanTask,
    selectProduct
  };
});
