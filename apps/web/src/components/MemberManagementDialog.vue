<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { storeToRefs } from "pinia";
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElOption,
  ElSelect,
  ElTag
} from "element-plus";
import { Pencil, Plus, RefreshCw, Users } from "@lucide/vue";
import { USER_ROLES, type User, type UserRole } from "@amazon-monitor/shared";
import { useUsersStore } from "../stores/users";
import { useSessionStore } from "../stores/session";
import { formatLocalDateTime } from "../utils/formatters-time";

const props = defineProps<{ visible: boolean }>();
const emit = defineEmits<{ "update:visible": [value: boolean] }>();

const store = useUsersStore();
const session = useSessionStore();
const { users, loading, saving, error } = storeToRefs(store);
const editorOpen = ref(false);
const editingId = ref<number | null>(null);
const form = reactive({
  username: "",
  password: "",
  displayName: "",
  email: "",
  role: "operator" as UserRole,
  status: "active" as User["status"]
});

const visible = computed({
  get: () => props.visible,
  set: (value: boolean) => emit("update:visible", value)
});
const activeCount = computed(() => users.value.filter((user) => user.status === "active").length);
const roleLabels: Record<UserRole, string> = {
  admin: "管理员",
  manager: "经理",
  operator: "运营",
  ads_operator: "广告运营",
  product_researcher: "选品研究",
  viewer: "只读",
  developer: "开发（只读）"
};

watch(() => props.visible, async (open) => {
  if (!open) {
    editorOpen.value = false;
    return;
  }
  resetEditor();
  try { await store.loadUsers(); } catch { /* the store exposes the error inline */ }
});

async function refreshUsers(): Promise<void> {
  try { await store.loadUsers(); } catch { /* inline error remains visible */ }
}

function resetEditor(): void {
  editingId.value = null;
  Object.assign(form, {
    username: "",
    password: "",
    displayName: "",
    email: "",
    role: "operator" as UserRole,
    status: "active" as User["status"]
  });
}

function openCreate(): void {
  resetEditor();
  editorOpen.value = true;
}

function openEdit(user: User): void {
  editingId.value = user.id;
  Object.assign(form, {
    username: user.username,
    password: "",
    displayName: user.displayName ?? "",
    email: user.email ?? "",
    role: user.role,
    status: user.status
  });
  editorOpen.value = true;
}

async function submit(): Promise<void> {
  const displayName = form.displayName.trim() || null;
  const email = form.email.trim() || null;
  try {
    if (editingId.value === null) {
      if (!form.username.trim() || form.password.length < 8) {
        ElMessage.warning("请填写用户名和至少 8 位的初始密码。");
        return;
      }
      await store.createUser({
        username: form.username.trim(),
        password: form.password,
        role: form.role,
        displayName,
        email
      });
      ElMessage.success("成员已创建。");
    } else {
      await store.updateUser(editingId.value, {
        role: form.role,
        status: form.status,
        displayName,
        email,
        ...(form.password ? { password: form.password } : {})
      });
      ElMessage.success("成员设置已保存；重置密码或停用后，旧会话会立即失效。");
    }
    editorOpen.value = false;
    resetEditor();
  } catch { /* the store exposes the API error inline */ }
}
</script>

<template>
  <ElDialog
    v-model="visible"
    title="成员与权限"
    width="min(920px, calc(100vw - 32px))"
    class="member-management-dialog"
    destroy-on-close
  >
    <div class="member-management">
      <header class="member-management__summary">
        <span><Users :size="16" aria-hidden="true" /> 共 {{ users.length }} 名成员 · {{ activeCount }} 名启用</span>
        <div>
          <ElButton :loading="loading" aria-label="刷新成员列表" @click="refreshUsers"><RefreshCw :size="14" />刷新</ElButton>
          <ElButton type="primary" @click="openCreate"><Plus :size="14" />新增成员</ElButton>
        </div>
      </header>

      <p class="member-management__hint">角色变更立即生效；停用成员或重置密码会撤销该成员的全部现有会话。</p>
      <p v-if="error" class="member-management__error" role="alert">{{ error }}</p>

      <section v-if="editorOpen" class="member-editor" aria-label="成员编辑表单">
        <h3>{{ editingId === null ? "新增成员" : "编辑成员" }}</h3>
        <form @submit.prevent="submit">
          <label><span>用户名</span><ElInput v-model="form.username" :disabled="editingId !== null" autocomplete="off" /></label>
          <label><span>显示名称</span><ElInput v-model="form.displayName" autocomplete="off" /></label>
          <label><span>邮箱</span><ElInput v-model="form.email" type="email" autocomplete="off" /></label>
          <label>
            <span>{{ editingId === null ? "初始密码" : "重置密码（可选）" }}</span>
            <ElInput v-model="form.password" type="password" show-password autocomplete="new-password" :placeholder="editingId === null ? '至少 8 位' : '留空则不修改'" />
          </label>
          <label><span>角色</span><ElSelect v-model="form.role"><ElOption v-for="role in USER_ROLES" :key="role" :label="roleLabels[role]" :value="role" /></ElSelect></label>
          <label v-if="editingId !== null"><span>账号状态</span><ElSelect v-model="form.status" :disabled="editingId === session.user?.id"><ElOption label="启用" value="active" /><ElOption label="停用" value="disabled" /></ElSelect></label>
          <div class="member-editor__actions">
            <ElButton @click="editorOpen = false">取消</ElButton>
            <ElButton type="primary" :loading="saving" native-type="submit">{{ editingId === null ? "创建成员" : "保存设置" }}</ElButton>
          </div>
        </form>
      </section>

      <div class="table-wrap member-table-wrap">
        <table>
          <thead><tr><th>成员</th><th>角色</th><th>状态</th><th>最近登录</th><th>操作</th></tr></thead>
          <tbody>
            <tr v-for="user in users" :key="user.id">
              <td><strong>{{ user.displayName || user.username }}</strong><small>{{ user.username }}{{ user.email ? ` · ${user.email}` : "" }}</small></td>
              <td><ElTag size="small" :type="user.role === 'admin' ? 'warning' : 'info'">{{ roleLabels[user.role] }}</ElTag></td>
              <td><ElTag size="small" :type="user.status === 'active' ? 'success' : 'danger'">{{ user.status === "active" ? "启用" : "停用" }}</ElTag></td>
              <td>{{ user.lastLoginAt ? formatLocalDateTime(user.lastLoginAt) : "从未登录" }}</td>
              <td><ElButton text size="small" :aria-label="`编辑成员 ${user.username}`" @click="openEdit(user)"><Pencil :size="14" />编辑</ElButton></td>
            </tr>
            <tr v-if="!loading && users.length === 0"><td colspan="5" class="member-table__empty">暂无成员。</td></tr>
          </tbody>
        </table>
      </div>
    </div>
  </ElDialog>
</template>

<style scoped>
.member-management { display: grid; gap: 12px; }
.member-management__summary { align-items: center; display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; }
.member-management__summary > span { align-items: center; color: var(--apple-label-secondary); display: inline-flex; font-size: 13px; gap: 6px; }
.member-management__summary > div { display: flex; gap: 6px; }
.member-management__hint { color: var(--apple-label-secondary); font-size: 12px; margin: 0; }
.member-management__error { color: var(--apple-red-text); font-size: 12px; margin: 0; overflow-wrap: anywhere; }
.member-editor { background: var(--apple-canvas-sunken); border: 1px solid var(--apple-separator); border-radius: var(--radius-panel); padding: 12px; }
.member-editor h3 { font-size: 14px; margin: 0 0 10px; }
.member-editor form { display: grid; gap: 10px; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.member-editor label { display: grid; gap: 5px; min-width: 0; }
.member-editor label > span { color: var(--apple-label-secondary); font-size: 12px; }
.member-editor__actions { align-items: end; display: flex; gap: 6px; grid-column: 1 / -1; justify-content: flex-end; }
.member-table-wrap { max-height: min(48vh, 460px); overflow: auto; }
.member-table-wrap td strong, .member-table-wrap td small { display: block; }
.member-table-wrap td small { color: var(--apple-label-secondary); font-size: 11px; margin-top: 2px; }
.member-table__empty { color: var(--apple-label-secondary); text-align: center; }
@media (max-width: 720px) {
  .member-editor form { grid-template-columns: 1fr; }
  .member-management__summary { align-items: flex-start; }
}
</style>
