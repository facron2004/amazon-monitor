<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { nextAuthMode, nextAuthTabTarget } from "./auth-dialog-a11y";
import { Activity, ArrowRight, Database, Layers, KeyRound, LockKeyhole, ShieldCheck, TriangleAlert, UserRound } from "@lucide/vue";

interface Props {
  visible: boolean;
  usernameInput: string;
  passwordInput: string;
  setupTokenInput?: string;
  authError: string;
  loading?: boolean;
  mode?: "login" | "register";
  registrationAvailable?: boolean;
  setupTokenRequired?: boolean;
  setupTokenConfigured?: boolean;
}

interface Emits {
  (e: "update:username-input", value: string): void;
  (e: "update:password-input", value: string): void;
  (e: "update:setup-token-input", value: string): void;
  (e: "submit"): void;
  (e: "switch-mode", value: "login" | "register"): void;
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  mode: "login",
  registrationAvailable: true,
  setupTokenRequired: false,
  setupTokenConfigured: false,
  setupTokenInput: ""
});
const emit = defineEmits<Emits>();

const dialogRef = ref<HTMLElement | null>(null);
const usernameRef = ref<HTMLInputElement | null>(null);
const errorRef = ref<HTMLElement | null>(null);
let previouslyFocused: HTMLElement | null = null;

const title = computed(() => (props.mode === "register" ? "创建管理员账号" : "登录监控台"));
const titleId = "auth-dialog-title";
const copy = computed(() =>
  props.mode === "register"
    ? "首次初始化会替换默认管理员，并在创建后自动进入看板。"
    : "使用管理员或运营账号进入类目、关键词和竞品复盘。"
);
const submitLabel = computed(() => {
  if (props.loading) return props.mode === "register" ? "正在创建" : "正在登录";
  return props.mode === "register" ? "创建并登录" : "登录";
});
const submitDisabled = computed(() => props.loading || (props.mode === "register"
  && props.setupTokenRequired
  && (!props.setupTokenConfigured || props.setupTokenInput.trim().length === 0)));

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])"
].join(",");

function focusableElements(): HTMLElement[] {
  const root = dialogRef.value;
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => {
    if (element.getAttribute("aria-hidden") === "true") return false;
    return element.tabIndex >= 0;
  });
}

function focusInitial(): void {
  if (typeof document === "undefined") return;
  const username = usernameRef.value;
  if (username) {
    username.focus();
    return;
  }
  focusableElements()[0]?.focus();
}

function trapTab(event: KeyboardEvent): void {
  if (event.key !== "Tab" || typeof document === "undefined") return;
  const root = dialogRef.value;
  const items = focusableElements();
  const active = document.activeElement;
  const currentIndex = active instanceof HTMLElement ? items.indexOf(active) : -1;
  const target = nextAuthTabTarget(currentIndex, items.length, event.shiftKey);
  if (target === null && items.length > 0) return;
  event.preventDefault();
  (items[target ?? 0] ?? root)?.focus();
}

function focusMode(mode: "login" | "register"): void {
  void nextTick(() => {
    dialogRef.value?.querySelector<HTMLElement>(`[data-auth-mode="${mode}"]`)?.focus();
  });
}

function onModeKeydown(event: KeyboardEvent): void {
  const key = event.key;
  if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
  event.preventDefault();
  const target = nextAuthMode(props.mode, key);
  emit("switch-mode", target);
  focusMode(target);
}

function onDocumentKeydown(event: KeyboardEvent): void {
  trapTab(event);
}

watch(
  () => props.visible,
  async (visible) => {
    if (typeof document === "undefined") return;
    document.removeEventListener("keydown", onDocumentKeydown);
    if (visible) {
      previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      document.addEventListener("keydown", onDocumentKeydown);
      await nextTick();
      focusInitial();
      return;
    }
    const restore = previouslyFocused;
    previouslyFocused = null;
    restore?.focus();
  },
  { immediate: true }
);

watch(
  () => props.authError,
  async (message) => {
    if (typeof document === "undefined" || !message || !props.visible) return;
    await nextTick();
    errorRef.value?.focus();
  }
);

onBeforeUnmount(() => {
  if (typeof document !== "undefined") document.removeEventListener("keydown", onDocumentKeydown);
  previouslyFocused = null;
});
</script>

<template>
  <div v-if="visible" class="auth-overlay">
    <div
      ref="dialogRef"
      class="auth-shell"
      role="dialog"
      aria-modal="true"
      tabindex="-1"
      :aria-labelledby="titleId"
      aria-describedby="auth-dialog-copy"
    >
      <section class="auth-brand-panel">
        <div class="auth-brand">
          <span class="auth-brand-mark">
            <Database :size="24" aria-hidden="true" />
          </span>
          <div>
            <strong>亚马逊运营监控台</strong>
            <span>采集、情报、行动复盘</span>
          </div>
        </div>

        <div class="auth-hero-copy">
          <p class="auth-kicker">运营控制台</p>
          <h2>把榜单变化和后续动作放回同一张工作台。</h2>
          <p>登录后继续查看类目榜单、关键词排名、竞品池和行动中心，不需要在多个工具之间切换。</p>
        </div>

        <div class="auth-signal-board" aria-label="监控台能力概览">
          <article>
            <span class="auth-signal-icon"><Activity :size="18" aria-hidden="true" /></span>
            <div>
              <strong>采集状态</strong>
              <small>队列、Worker 和快照新鲜度集中查看</small>
            </div>
          </article>
          <article>
            <span class="auth-signal-icon"><Layers :size="18" aria-hidden="true" /></span>
            <div>
              <strong>类目情报</strong>
              <small>榜单、品牌压力和评价增长串联复盘</small>
            </div>
          </article>
          <article>
            <span class="auth-signal-icon"><ShieldCheck :size="18" aria-hidden="true" /></span>
            <div>
              <strong>行动中心</strong>
              <small>预警、任务和 SOP 形成闭环</small>
            </div>
          </article>
        </div>
      </section>

      <section class="auth-card">
        <div class="auth-header">
          <p class="auth-kicker">{{ mode === 'register' ? 'Initial Setup' : 'Secure Access' }}</p>
          <h3 :id="titleId">{{ title }}</h3>
          <p id="auth-dialog-copy">{{ copy }}</p>
        </div>

        <div class="auth-mode-switch" role="tablist" aria-label="登录模式">
          <button
            type="button"
            :class="{ active: mode === 'login' }"
            role="tab"
            data-auth-mode="login"
            :aria-selected="mode === 'login'"
            :tabindex="mode === 'login' ? 0 : -1"
            @click="emit('switch-mode', 'login')"
            @keydown="onModeKeydown"
          >
            登录
          </button>
          <button
            v-if="registrationAvailable"
            type="button"
            :class="{ active: mode === 'register' }"
            role="tab"
            data-auth-mode="register"
            :aria-selected="mode === 'register'"
            :tabindex="mode === 'register' ? 0 : -1"
            @click="emit('switch-mode', 'register')"
            @keydown="onModeKeydown"
          >
            初始化账号
          </button>
        </div>

        <form class="auth-form" @submit.prevent="emit('submit')">
          <label class="auth-field" for="auth-username">
            <span>账号</span>
            <div class="auth-input-wrap">
              <UserRound :size="17" aria-hidden="true" />
              <input
                id="auth-username"
                ref="usernameRef"
                :value="usernameInput"
                type="text"
                placeholder="请输入用户名"
                class="auth-input"
                required
                autocomplete="username"
                :aria-invalid="Boolean(authError)"
                :aria-describedby="authError ? 'auth-error' : undefined"
                :disabled="loading"
                @input="emit('update:username-input', ($event.target as HTMLInputElement).value)"
              />
            </div>
          </label>

          <label class="auth-field" for="auth-password">
            <span>密码</span>
            <div class="auth-input-wrap">
              <LockKeyhole :size="17" aria-hidden="true" />
              <input
                id="auth-password"
                :value="passwordInput"
                type="password"
                placeholder="请输入密码"
                class="auth-input"
                required
                :autocomplete="mode === 'register' ? 'new-password' : 'current-password'"
                :aria-invalid="Boolean(authError)"
                :aria-describedby="authError ? 'auth-error' : undefined"
                :disabled="loading"
                @input="emit('update:password-input', ($event.target as HTMLInputElement).value)"
              />
            </div>
          </label>

          <label v-if="mode === 'register' && setupTokenRequired" class="auth-field" for="auth-setup-token">
            <span>初始化令牌</span>
            <div class="auth-input-wrap">
              <KeyRound :size="17" aria-hidden="true" />
              <input
                id="auth-setup-token"
                :value="setupTokenInput"
                type="password"
                placeholder="部署提供的一次性初始化令牌"
                class="auth-input"
                autocomplete="off"
                :disabled="loading || !setupTokenConfigured"
                @input="emit('update:setup-token-input', ($event.target as HTMLInputElement).value)"
              />
            </div>
          </label>

          <p v-if="mode === 'register' && setupTokenRequired && !setupTokenConfigured" class="auth-error-msg" role="status">
            <TriangleAlert :size="14" aria-hidden="true" />
            部署未配置 DESKTOP_SETUP_TOKEN；请在服务环境设置一次性令牌后重试，或联系部署方完成初始化。
          </p>

          <p
            v-if="authError"
            id="auth-error"
            ref="errorRef"
            class="auth-error-msg"
            role="alert"
            tabindex="-1"
          >{{ authError }}</p>

          <button
            type="submit"
            class="primary auth-submit-btn"
            :disabled="submitDisabled"
            :aria-busy="loading"
          >
            <span>{{ submitLabel }}</span>
            <ArrowRight :size="17" aria-hidden="true" />
          </button>
        </form>

        <p class="auth-footnote">
          {{ mode === 'register'
            ? '已有账号时请切回登录，新增成员由管理员在系统内创建。'
            : registrationAvailable ? '首次使用请先初始化管理员账号。' : '环境已初始化；新增成员请联系管理员。' }}
        </p>
      </section>
    </div>
  </div>
</template>
