<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onUnmounted, ref, watch } from "vue";
import { Database, LogOut, Users, X } from "@lucide/vue";
import type { TabKey } from "../constants/tabs";
import { APP_VERSION, VERSION_RELEASE_DATE } from "../constants/version";
import { useWriteAccess } from "../composables/useWriteAccess";
import { useVisibleTabs } from "../composables/useVisibleTabs";
import { useSessionStore } from "../stores/session";
// Loaded on demand: a static import would pull Element Plus into the entry chunk.
const MemberManagementDialog = defineAsyncComponent(() => import("./MemberManagementDialog.vue"));

const { canWrite: canManageUsers } = useWriteAccess("manage_users");
const { visibleTabs } = useVisibleTabs();
const memberManagementOpen = ref(false);

const sessionStore = useSessionStore();
const session = computed(() => sessionStore.user);

const roleLabels: Record<string, string> = {
  admin: "管理员",
  operator: "运营",
  developer: "开发",
  viewer: "只读"
};

const accountLabel = computed(() => {
  if (!session.value) return null;
  const name = session.value.displayName?.trim() || session.value.username;
  const role = roleLabels[session.value.role] ?? session.value.role;
  return { name, role };
});

const loggingOut = ref(false);

async function handleLogout(): Promise<void> {
  if (loggingOut.value) return;
  loggingOut.value = true;
  try {
    await sessionStore.logout();
    emit("close");
  } finally {
    loggingOut.value = false;
  }
}

const props = defineProps<{
  activeTab: TabKey;
  isOpen: boolean;
}>();

const emit = defineEmits<{
  (event: "update:activeTab", value: TabKey): void;
  (event: "close"): void;
}>();

const sidebarEl = ref<HTMLElement | null>(null);
const narrowQuery = typeof window === "undefined" ? null : window.matchMedia("(max-width: 1180px)");
const isNarrow = ref(narrowQuery?.matches ?? false);

function syncNarrow(): void {
  isNarrow.value = narrowQuery?.matches ?? false;
}

narrowQuery?.addEventListener("change", syncNarrow);
onUnmounted(() => narrowQuery?.removeEventListener("change", syncNarrow));

function navButtons(): HTMLButtonElement[] {
  return Array.from(sidebarEl.value?.querySelectorAll<HTMLButtonElement>(".nav button") ?? []);
}

function moveFocus(offset: number): void {
  const buttons = navButtons();
  if (buttons.length === 0) return;
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = current < 0 ? (offset < 0 ? buttons.length - 1 : 0) : (current + offset + buttons.length) % buttons.length;
  buttons[next]?.focus();
}

function onSidebarKeydown(event: KeyboardEvent): void {
  if (event.key === "Escape") {
    if (isNarrow.value && props.isOpen) {
      event.preventDefault();
      emit("close");
    }
    return;
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    moveFocus(1);
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    moveFocus(-1);
  } else if (event.key === "Home") {
    event.preventDefault();
    navButtons()[0]?.focus();
  } else if (event.key === "End") {
    event.preventDefault();
    const buttons = navButtons();
    buttons[buttons.length - 1]?.focus();
  }
}

watch(() => props.isOpen, async (open) => {
  if (!open || !isNarrow.value) return;
  await nextTick();
  const buttons = navButtons();
  const current = buttons.find((button) => button.getAttribute("aria-current") === "page");
  (current ?? buttons[0])?.focus();
});

const monitorTabs = computed(() =>
  visibleTabs.value.filter((tab) =>
    [
      "overview",
      "categories",
      "keywords",
      "competitors",
      "products",
      "inventory",
      "profit",
      "listing-health",
      "ads",
      "review-voc"
    ].includes(tab.key)
  )
);

const followUpTabs = computed(() =>
  visibleTabs.value.filter((tab) => ["action-center", "agent-os", "ai-agents", "tasks", "promotions", "sops"].includes(tab.key))
);

const systemTabs = computed(() => visibleTabs.value.filter((tab) => ["rules", "data-sources", "alerts", "notifications", "reports", "logs"].includes(tab.key)));

</script>

<template>
  <aside
    ref="sidebarEl"
    :class="['sidebar', { 'sidebar-open': isOpen }]"
    :inert="isNarrow && !isOpen"
    @keydown="onSidebarKeydown"
  >
    <div class="brand">
      <div class="brand-mark">
        <Database :size="20" />
      </div>
      <div>
        <strong>亚马逊监控台</strong>
        <span>类目、关键词与竞品运营视图</span>
      </div>
      <button class="icon-button sidebar-close" type="button" aria-label="关闭导航" @click="emit('close')">
        <X :size="18" />
      </button>
    </div>

    <div class="sidebar-nav-group">
      <p class="sidebar-section-label">监控视图</p>
      <nav class="nav" aria-label="监控视图">
        <button
          v-for="tab in monitorTabs"
          :key="tab.key"
          :class="{ active: activeTab === tab.key }"
          :aria-current="activeTab === tab.key ? 'page' : undefined"
          type="button"
          @click="emit('update:activeTab', tab.key); emit('close')"
        >
          <component :is="tab.icon" :size="18" />
          <span>{{ tab.label }}</span>
        </button>
      </nav>
    </div>

    <div class="sidebar-nav-group">
      <p class="sidebar-section-label">跟进视图</p>
      <nav class="nav nav-secondary" aria-label="跟进视图">
        <button
          v-for="tab in followUpTabs"
          :key="tab.key"
          :class="{ active: activeTab === tab.key }"
          :aria-current="activeTab === tab.key ? 'page' : undefined"
          type="button"
          @click="emit('update:activeTab', tab.key); emit('close')"
        >
          <component :is="tab.icon" :size="18" />
          <span>{{ tab.label }}</span>
        </button>
      </nav>
    </div>

    <div class="sidebar-nav-group">
      <p class="sidebar-section-label">系统工具</p>
      <nav class="nav nav-secondary" aria-label="系统工具">
        <button v-for="tab in systemTabs" :key="tab.key" :class="{ active: activeTab === tab.key }" :aria-current="activeTab === tab.key ? 'page' : undefined" type="button" @click="emit('update:activeTab', tab.key); emit('close')">
          <component :is="tab.icon" :size="18" />
          <span>{{ tab.label }}</span>
        </button>
      </nav>
    </div>

    <div v-if="accountLabel" class="sidebar-account">
      <div class="sidebar-account__id">
        <strong :title="accountLabel.name">{{ accountLabel.name }}</strong>
        <span>{{ accountLabel.role }}</span>
      </div>
      <button
        v-if="canManageUsers"
        class="icon-button"
        type="button"
        aria-label="成员与权限"
        title="成员与权限"
        @click="memberManagementOpen = true"
      >
        <Users :size="16" />
      </button>
      <button
        class="icon-button sidebar-account__logout"
        type="button"
        aria-label="退出登录"
        title="退出登录"
        :disabled="loggingOut"
        @click="handleLogout"
      >
        <LogOut :size="16" />
      </button>
    </div>

    <a class="sidebar-version" href="/CHANGELOG.md" target="_blank" rel="noopener noreferrer" :title="`版本 v${APP_VERSION} · 发布于 ${VERSION_RELEASE_DATE}`">
      <span class="sidebar-version-tag">v{{ APP_VERSION }}</span>
      <span class="sidebar-version-date">发布于 {{ VERSION_RELEASE_DATE }}</span>
    </a>
    <MemberManagementDialog v-model:visible="memberManagementOpen" />
  </aside>
</template>
