<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import { ElButton, ElDialog, ElInput, ElMessage, ElOption, ElSelect, ElTag } from "element-plus";
import { BadgeDollarSign, RefreshCw, Save, Settings, ShieldCheck } from "@lucide/vue";
import {
  type ProductProfitPlan,
  type ProductProfitScenario,
  type ProfitActionKind,
  type ProfitPlanLevel
} from "@amazon-monitor/shared";
import { useProfitStore } from "../stores/profit";
import { useWriteAccess } from "../composables/useWriteAccess";
import { formatMarketplaceMoney } from "../utils/marketplace-money";
import ProfitActionPanel from "./profit/ProfitActionPanel.vue";

const props = defineProps<{ date: string }>();

const store = useProfitStore();
const {
  plans,
  selectedProductId,
  selectedPlan,
  loading,
  saving,
  creatingTaskProductId,
  taskIdsByAction,
  error,
  query,
  level
} = storeToRefs(store);
const { canWrite: canViewProfitDetails } = useWriteAccess("view_profit_details");
const { canWrite: canManageProfit } = useWriteAccess("manage_profit");
const { canWrite: canManageWorkflow } = useWriteAccess("manage_workflow");

const settingDialogOpen = ref(false);
const settingForm = reactive({
  productId: 0,
  purchaseCost: null as number | string | null,
  inboundFreight: null as number | string | null,
  fbaFee: null as number | string | null,
  referralFeeRate: 0.15 as number | string,
  storageFee: null as number | string | null,
  returnLossRate: 0.03 as number | string,
  targetMarginRate: 0.3 as number | string,
  minimumMarginRate: 0.2 as number | string,
  dealFee: null as number | string | null
});

const riskCount = computed(() => plans.value.filter((plan) => plan.level === "risk").length);
const watchCount = computed(() => plans.value.filter((plan) => plan.level === "watch").length);
const dataGapCount = computed(() => plans.value.filter((plan) => plan.level === "data_gap").length);
const projectedProfitByMarketplace = computed(() => {
  const totals = new Map<string, number>();
  if (!canViewProfitDetails.value) return totals;
  for (const plan of plans.value) {
    const current = currentScenario(plan);
    if (current?.profitPerUnit === null || current?.profitPerUnit === undefined || plan.unitsSold === null) continue;
    totals.set(plan.marketplace, (totals.get(plan.marketplace) ?? 0) + current.profitPerUnit * plan.unitsSold);
  }
  return totals;
});
const projectedProfitLabel = computed(() => {
  if (!canViewProfitDetails.value) return "受限";
  const entries = [...projectedProfitByMarketplace.value.entries()];
  if (entries.length === 0) return "-";
  if (entries.length > 1) return `${entries.length} 个站点`;
  return formatMarketplaceMoney(entries[0][1], entries[0][0]);
});
watch(() => props.date, async (date) => {
  await store.fetchPlans(date);
});

onMounted(async () => {
  await store.fetchPlans(props.date);
});

function selectPlan(plan: ProductProfitPlan): void {
  store.selectProduct(plan.productId);
}

function openSettingDialog(plan?: ProductProfitPlan | null): void {
  if (!canManageProfit.value) return;
  const target = plan ?? selectedPlan.value;
  if (!target) return;
  settingForm.productId = target.productId;
  settingForm.purchaseCost = target.setting?.purchaseCost ?? null;
  settingForm.inboundFreight = target.setting?.inboundFreight ?? null;
  settingForm.fbaFee = target.setting?.fbaFee ?? null;
  settingForm.referralFeeRate = target.setting?.referralFeeRate ?? 0.15;
  settingForm.storageFee = target.setting?.storageFee ?? null;
  settingForm.returnLossRate = target.setting?.returnLossRate ?? 0.03;
  settingForm.targetMarginRate = target.setting?.targetMarginRate ?? target.targetMarginRate;
  settingForm.minimumMarginRate = target.setting?.minimumMarginRate ?? target.minimumMarginRate;
  settingForm.dealFee = target.setting?.dealFee ?? null;
  settingDialogOpen.value = true;
}

async function submitSetting(): Promise<void> {
  if (!canManageProfit.value) return;
  if (settingForm.productId <= 0) {
    ElMessage.warning("请先选择 SKU 再保存利润设置。");
    return;
  }
  try {
    await store.saveSetting(settingForm.productId, {
      purchaseCost: cleanNumber(settingForm.purchaseCost),
      inboundFreight: cleanNumber(settingForm.inboundFreight),
      fbaFee: cleanNumber(settingForm.fbaFee),
      referralFeeRate: cleanNumber(settingForm.referralFeeRate),
      storageFee: cleanNumber(settingForm.storageFee),
      returnLossRate: cleanNumber(settingForm.returnLossRate),
      targetMarginRate: cleanNumber(settingForm.targetMarginRate),
      minimumMarginRate: cleanNumber(settingForm.minimumMarginRate),
      dealFee: cleanNumber(settingForm.dealFee),
      dataSource: "manual",
      syncStatus: "manual"
    }, props.date);
    settingDialogOpen.value = false;
    ElMessage.success("利润设置已保存。");
  } catch (err) {
    ElMessage.error((err as Error).message);
  }
}

async function createPriceActionTask(actionKind: ProfitActionKind): Promise<void> {
  const plan = selectedPlan.value;
  if (!plan) return;
  try {
    const result = await store.createActionTask(plan.productId, actionKind, props.date);
    ElMessage.success(result.created ? `价格任务 #${result.taskId} 已创建` : `价格任务 #${result.taskId} 已存在`);
  } catch (err) {
    ElMessage.error((err as Error).message);
  }
}

function currentScenario(plan: ProductProfitPlan): ProductProfitScenario | null {
  return plan.scenarios.find((scenario) => scenario.kind === "current") ?? null;
}

function levelType(value: ProfitPlanLevel): "success" | "warning" | "danger" | "info" {
  if (value === "healthy") return "success";
  if (value === "risk") return "danger";
  if (value === "data_gap") return "info";
  return "warning";
}

function levelLabel(value: ProfitPlanLevel): string {
  if (value === "risk") return "风险";
  if (value === "watch") return "关注";
  if (value === "data_gap") return "数据缺口";
  return "健康";
}

function formatMoney(value: number | null | undefined, marketplace = selectedPlan.value?.marketplace ?? "US"): string {
  if (value == null) return "-";
  return formatMarketplaceMoney(value, marketplace);
}

function formatPercent(value: number | null | undefined): string {
  if (value == null) return "-";
  return `${Math.round(value * 1000) / 10}%`;
}

function cleanNumber(value: number | string | null): number | null {
  if (value === null || value === "") return null;
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : null;
}

</script>

<template>
  <section class="view profit-view">
    <p v-if="!canViewProfitDetails" class="profit-access-note">
      当前角色可查看价格安全线、毛利率与风险信号；成本假设、销售额、广告花费和绝对利润已隐藏。
    </p>
    <header class="profit-toolbar panel">
      <div>
        <p class="eyebrow">价格安全线</p>
        <h2>利润规划</h2>
      </div>
      <div class="profit-toolbar__actions">
        <ElInput v-model="query" clearable placeholder="搜索 SKU / ASIN / 标题" style="width: 260px" @keyup.enter="store.fetchPlans(props.date)" />
        <ElSelect v-model="level" clearable aria-label="按利润状态筛选" placeholder="状态" style="width: 150px" @change="store.fetchPlans(props.date)">
          <ElOption label="风险" value="risk" />
          <ElOption label="关注" value="watch" />
          <ElOption label="数据缺口" value="data_gap" />
          <ElOption label="健康" value="healthy" />
        </ElSelect>
        <ElButton :loading="loading" @click="store.fetchPlans(props.date)">
          <template #icon><RefreshCw :size="14" /></template>
          刷新
        </ElButton>
        <ElButton v-if="canManageProfit" type="primary" :disabled="!selectedPlan" @click="openSettingDialog()">
          <template #icon><Settings :size="14" /></template>
          设置
        </ElButton>
      </div>
    </header>

    <div class="metrics profit-metrics">
      <article class="metric">
        <span>已规划 SKU</span>
        <strong>{{ plans.length }}</strong>
      </article>
      <article class="metric hot">
        <span>毛利风险</span>
        <strong>{{ riskCount }}</strong>
      </article>
      <article class="metric">
        <span>关注 / 数据缺口</span>
        <strong>{{ watchCount }} / {{ dataGapCount }}</strong>
      </article>
      <article class="metric review-metric">
        <span>当前利润</span>
        <strong>{{ projectedProfitLabel }}</strong>
      </article>
    </div>

    <p v-if="error" class="profit-error">{{ error }}</p>

    <div class="profit-layout">
      <section class="panel profit-list-panel">
        <div class="panel-head">
          <div>
            <h2>价格安全线</h2>
            <span>数据日期 {{ props.date }}</span>
          </div>
        </div>

        <div v-if="loading && plans.length === 0" class="empty-state compact-empty">
          <RefreshCw :size="22" class="spinning" />
          <p>正在加载利润计划…</p>
        </div>

        <div v-else-if="plans.length === 0" class="empty-state">
          <BadgeDollarSign :size="28" />
          <p>当前筛选条件下没有匹配的利润计划。</p>
        </div>

        <div v-else class="table-wrap compact-scroll profit-table-wrap">
          <table>
            <thead>
              <tr>
                <th>SKU</th>
                <th>价格</th>
                <th>当前毛利率</th>
                <th>安全底价</th>
                <th>目标价</th>
                <th>状态</th>
                <th>首要问题</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="plan in plans"
                :key="plan.productId"
                :class="{ selected: selectedProductId === plan.productId }"
                @click="selectPlan(plan)"
              >
                <td class="profit-product-cell">
                  <strong>{{ plan.sku }}</strong>
                  <span>{{ plan.asin }} · {{ plan.marketplace }} · {{ plan.brand || "未知品牌" }}</span>
                  <small>{{ plan.productTitle }}</small>
                </td>
                <td>
                  <strong>{{ formatMoney(plan.averageSellingPrice, plan.marketplace) }}</strong>
                  <small>{{ plan.unitsSold ?? "-" }} 件</small>
                </td>
                <td>
                  <strong>{{ formatPercent(currentScenario(plan)?.marginRate) }}</strong>
                  <small v-if="canViewProfitDetails">{{ formatMoney(currentScenario(plan)?.profitPerUnit, plan.marketplace) }} / 件</small>
                  <small v-else>成本明细受限</small>
                </td>
                <td><strong>{{ formatMoney(plan.minimumSafePrice, plan.marketplace) }}</strong></td>
                <td><strong>{{ formatMoney(plan.targetMarginPrice, plan.marketplace) }}</strong></td>
                <td><ElTag :type="levelType(plan.level)" size="small">{{ levelLabel(plan.level) }}</ElTag></td>
                <td>
                  <strong>{{ plan.issues[0]?.label ?? "无阻塞问题" }}</strong>
                  <small>{{ plan.issues[0]?.priority ?? "P2" }}</small>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <aside class="panel profit-detail-panel">
        <div v-if="!selectedPlan" class="empty-state">
          <ShieldCheck :size="28" />
          <p>选择一个 SKU 查看价格安全线。</p>
        </div>
        <template v-else>
          <div class="panel-head">
            <div>
              <h2>{{ selectedPlan.sku }}</h2>
              <span>{{ selectedPlan.asin }} · {{ selectedPlan.date ?? "无指标日期" }}</span>
            </div>
            <ElButton v-if="canManageProfit" size="small" @click="openSettingDialog(selectedPlan)">
              <template #icon><Settings :size="12" /></template>
              设置
            </ElButton>
          </div>

          <section class="profit-detail-grid">
            <div><span>平均售价</span><strong>{{ formatMoney(selectedPlan.averageSellingPrice) }}</strong></div>
            <div v-if="canViewProfitDetails"><span>广告花费 / 件</span><strong>{{ formatMoney(selectedPlan.adCostPerUnit) }}</strong></div>
            <div><span>安全底价</span><strong>{{ formatMoney(selectedPlan.minimumSafePrice) }}</strong></div>
            <div><span>目标毛利价</span><strong>{{ formatMoney(selectedPlan.targetMarginPrice) }}</strong></div>
          </section>

          <ProfitActionPanel
            :plan="selectedPlan"
            :can-manage-workflow="canManageWorkflow"
            :creating="creatingTaskProductId === selectedPlan.productId"
            :task-ids-by-action="taskIdsByAction"
            @create="createPriceActionTask"
          />

          <section class="profit-section">
            <h3>情景测算</h3>
            <div class="profit-scenario-grid">
              <article v-for="scenario in selectedPlan.scenarios" :key="scenario.kind">
                <span>{{ scenario.label }}</span>
                <strong>{{ formatMoney(scenario.price) }}</strong>
                <small>
                  {{ formatPercent(scenario.marginRate) }}
                  <template v-if="canViewProfitDetails"> · {{ formatMoney(scenario.profitPerUnit) }}/件</template>
                </small>
              </article>
            </div>
          </section>

          <section v-if="canViewProfitDetails" class="profit-section">
            <h3>成本假设</h3>
            <div class="profit-costs">
              <span>采购成本</span><strong>{{ formatMoney(selectedPlan.setting?.purchaseCost) }}</strong>
              <span>入库运费</span><strong>{{ formatMoney(selectedPlan.setting?.inboundFreight) }}</strong>
              <span>FBA 费用</span><strong>{{ formatMoney(selectedPlan.setting?.fbaFee) }}</strong>
              <span>销售佣金</span><strong>{{ formatPercent(selectedPlan.setting?.referralFeeRate) }}</strong>
              <span>退货损耗</span><strong>{{ formatPercent(selectedPlan.setting?.returnLossRate) }}</strong>
              <span>最低毛利率</span><strong>{{ formatPercent(selectedPlan.minimumMarginRate) }}</strong>
            </div>
          </section>

          <section class="profit-section">
            <h3>风险信号</h3>
            <div v-if="selectedPlan.issues.length === 0" class="profit-ok">当前售价与常规促销情景都在设定的安全线内。</div>
            <article v-for="issue in selectedPlan.issues" :key="issue.type" class="profit-issue">
              <ElTag :type="issue.priority === 'P0' ? 'danger' : 'warning'" size="small">{{ issue.priority }}</ElTag>
              <div>
                <strong>{{ issue.label }}</strong>
                <p>{{ issue.message }}</p>
                <small>{{ issue.suggestion }}</small>
              </div>
            </article>
          </section>
        </template>
      </aside>
    </div>

    <ElDialog v-if="canManageProfit" v-model="settingDialogOpen" title="利润设置" width="680px">
      <div class="profit-setting-form">
        <ElInput v-model.number="settingForm.purchaseCost" placeholder="采购成本" />
        <ElInput v-model.number="settingForm.inboundFreight" placeholder="入库运费" />
        <ElInput v-model.number="settingForm.fbaFee" placeholder="FBA 费用" />
        <ElInput v-model.number="settingForm.storageFee" placeholder="仓储费" />
        <ElInput v-model.number="settingForm.referralFeeRate" placeholder="销售佣金率，例如 0.15" />
        <ElInput v-model.number="settingForm.returnLossRate" placeholder="退货损耗率，例如 0.03" />
        <ElInput v-model.number="settingForm.targetMarginRate" placeholder="目标毛利率，例如 0.30" />
        <ElInput v-model.number="settingForm.minimumMarginRate" placeholder="最低毛利率，例如 0.20" />
        <ElInput v-model.number="settingForm.dealFee" class="wide" placeholder="活动折扣费" />
      </div>
      <template #footer>
        <ElButton @click="settingDialogOpen = false">取消</ElButton>
        <ElButton type="primary" :loading="saving" @click="submitSetting">
          <template #icon><Save :size="14" /></template>
          保存设置
        </ElButton>
      </template>
    </ElDialog>
  </section>
</template>

<style scoped src="../styles/profit.css"></style>
