import { computed } from "vue";
import { storeToRefs } from "pinia";
import type { UserRole } from "@amazon-monitor/shared";
import { useSessionStore } from "../stores/session";

/** Role-only policies intentionally mirror the backend's explicit route table. */
export function useRoleAccess(allowedRoles: readonly UserRole[]) {
  const { role } = storeToRefs(useSessionStore());
  const allowed = computed(() => role.value !== null && allowedRoles.includes(role.value));
  return { allowed };
}
