import { ref } from "vue";
import { defineStore } from "pinia";
import type { User } from "@amazon-monitor/shared";
import {
  createUser as createUserRequest,
  listUsers,
  updateUser as updateUserRequest,
  type CreateUserInput,
  type UpdateUserInput
} from "../api-auth";
import { toErrorMessage } from "../utils/error-message";

export const useUsersStore = defineStore("users", () => {
  const users = ref<User[]>([]);
  const loading = ref(false);
  const saving = ref(false);
  const error = ref("");

  async function loadUsers(): Promise<void> {
    loading.value = true;
    error.value = "";
    try {
      users.value = await listUsers();
    } catch (cause) {
      error.value = toErrorMessage(cause);
      throw cause;
    } finally {
      loading.value = false;
    }
  }

  async function createUser(input: CreateUserInput): Promise<User> {
    saving.value = true;
    error.value = "";
    try {
      const user = await createUserRequest(input);
      users.value = [...users.value, user].sort((left, right) => left.id - right.id);
      return user;
    } catch (cause) {
      error.value = toErrorMessage(cause);
      throw cause;
    } finally {
      saving.value = false;
    }
  }

  async function updateUser(id: number, input: UpdateUserInput): Promise<User> {
    saving.value = true;
    error.value = "";
    try {
      const user = await updateUserRequest(id, input);
      users.value = users.value.map((item) => item.id === id ? user : item);
      return user;
    } catch (cause) {
      error.value = toErrorMessage(cause);
      throw cause;
    } finally {
      saving.value = false;
    }
  }

  return { users, loading, saving, error, loadUsers, createUser, updateUser };
});
