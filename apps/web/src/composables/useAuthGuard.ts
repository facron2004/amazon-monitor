import { ref } from "vue";
import { fetchBootstrapStatus } from "../api-auth";
import { useSessionStore } from "../stores/session";

export function useAuthGuard(reloadCurrentView: () => Promise<void>) {
  const sessionStore = useSessionStore();
  const showAuthModal = ref(true);
  const mode = ref<"login" | "register">("login");
  const usernameInput = ref("admin");
  const passwordInput = ref("");
  const setupTokenInput = ref("");
  const authError = ref("");
  const bootstrapStatusLoaded = ref(false);
  const bootstrapAvailable = ref(false);
  const setupTokenRequired = ref(false);
  const setupTokenConfigured = ref(false);
  /**
   * In-flight lock for the auth form.
   *
   * The submit button is disabled through `session.loading`, but that flag is
   * owned by the store: any failure path that resets it early (or a future
   * action that doesn't set it at all) let a second click through and posted the
   * login / bootstrap-admin creation twice. The lock lives next to the request it
   * guards so it cannot drift from the store's own loading semantics.
   */
  const submitting = ref(false);

  function handleUnauthorized() {
    sessionStore.clearContext();
    showAuthModal.value = true;
  }

  async function handleAuthSubmit() {
    if (submitting.value) return;
    authError.value = "";
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    if (!username || !password) {
      authError.value = "请输入用户名和密码。";
      return;
    }

    submitting.value = true;
    try {
      if (mode.value === "register") {
        const ok = await sessionStore.registerBootstrapAdmin(username, password, setupTokenInput.value.trim() || undefined);
        if (!ok) {
          authError.value = sessionStore.error ?? "注册失败。";
          return;
        }
      } else {
        const ok = await sessionStore.login(username, password);
        if (!ok) {
          authError.value = sessionStore.error ?? "登录失败。";
          return;
        }
      }

      await reloadCurrentView();
      showAuthModal.value = false;
      passwordInput.value = "";
      setupTokenInput.value = "";
    } catch (error) {
      authError.value = error instanceof Error ? error.message : String(error);
    } finally {
      submitting.value = false;
    }
  }

  function switchMode(next: "login" | "register") {
    if (next === "register" && !bootstrapAvailable.value) return;
    mode.value = next;
    authError.value = "";
  }

  async function loadBootstrapStatus(): Promise<void> {
    try {
      const status = await fetchBootstrapStatus();
      bootstrapAvailable.value = status.available;
      setupTokenRequired.value = status.setupTokenRequired;
      setupTokenConfigured.value = status.setupTokenConfigured;
    } catch {
      // Authentication/session restoration owns the unavailable service state.
      // Keep the initialization tab hidden when its state cannot be verified.
      bootstrapAvailable.value = false;
      setupTokenRequired.value = false;
      setupTokenConfigured.value = false;
    } finally {
      bootstrapStatusLoaded.value = true;
    }
  }

  return {
    showAuthModal,
    mode,
    usernameInput,
    passwordInput,
    setupTokenInput,
    authError,
    submitting,
    bootstrapStatusLoaded,
    bootstrapAvailable,
    setupTokenRequired,
    setupTokenConfigured,
    loadBootstrapStatus,
    handleUnauthorized,
    handleAuthSubmit,
    switchMode
  };
}
