import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useSessionStore } from "../stores/session";
import { useAuthGuard } from "./useAuthGuard";

/**
 * `handleAuthSubmit` had no in-flight lock of its own: it relied entirely on
 * `session.loading` disabling the button. Any store path that reset that flag
 * before the request settled (or a future action that never set it) let a second
 * click through and posted the login / bootstrap-admin creation twice.
 */
describe("auth guard in-flight lock", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
  });

  it("issues a single login request for concurrent submits", async () => {
    let resolveLogin!: (ok: boolean) => void;
    const session = useSessionStore();
    const login = vi.spyOn(session, "login").mockImplementation(
      () => new Promise<boolean>((resolve) => {
        resolveLogin = resolve;
      })
    );
    const reload = vi.fn(async () => undefined);
    const guard = useAuthGuard(reload);
    guard.passwordInput.value = "secret";

    const first = guard.handleAuthSubmit();
    const second = guard.handleAuthSubmit();

    expect(login).toHaveBeenCalledTimes(1);
    expect(guard.submitting.value).toBe(true);

    resolveLogin(true);
    await Promise.all([first, second]);

    expect(reload).toHaveBeenCalledTimes(1);
    expect(guard.showAuthModal.value).toBe(false);
    expect(guard.passwordInput.value).toBe("");
    expect(guard.submitting.value).toBe(false);
  });

  it("locks bootstrap-admin creation the same way", async () => {
    let resolveRegister!: (ok: boolean) => void;
    const session = useSessionStore();
    const register = vi.spyOn(session, "registerBootstrapAdmin").mockImplementation(
      () => new Promise<boolean>((resolve) => {
        resolveRegister = resolve;
      })
    );
    const guard = useAuthGuard(async () => undefined);
    guard.mode.value = "register";
    guard.passwordInput.value = "secret";

    const first = guard.handleAuthSubmit();
    void guard.handleAuthSubmit();
    expect(register).toHaveBeenCalledTimes(1);

    resolveRegister(false);
    await first;
    // A failed attempt releases the lock so the user can retry.
    expect(guard.submitting.value).toBe(false);
    expect(guard.authError.value).toBeTruthy();
  });

  it("releases the lock after the request settles", async () => {
    const session = useSessionStore();
    const login = vi.spyOn(session, "login").mockResolvedValue(true);
    const guard = useAuthGuard(async () => undefined);
    guard.passwordInput.value = "secret";

    await guard.handleAuthSubmit();
    // A successful submit clears the password field, so re-enter it before the
    // second attempt — the point of the test is the lock, not the form reset.
    guard.passwordInput.value = "secret";
    await guard.handleAuthSubmit();

    expect(login).toHaveBeenCalledTimes(2);
  });

  it("does not start a request without credentials and never holds the lock", async () => {
    const session = useSessionStore();
    const login = vi.spyOn(session, "login").mockResolvedValue(true);
    const guard = useAuthGuard(async () => undefined);
    guard.passwordInput.value = "";

    await guard.handleAuthSubmit();

    expect(login).not.toHaveBeenCalled();
    expect(guard.submitting.value).toBe(false);
    expect(guard.authError.value).toBe("请输入用户名和密码。");
  });
});
