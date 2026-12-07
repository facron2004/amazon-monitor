import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { SessionContext } from "@amazon-monitor/shared";
import { fetchMe } from "../api-auth";
import { useSessionStore } from "./session";

vi.mock("../api-auth", () => ({
  fetchMe: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  registerBootstrapAdmin: vi.fn()
}));

const context: SessionContext = {
  user: {
    id: 1,
    orgId: 1,
    username: "admin",
    role: "admin",
    displayName: "Admin",
    email: null,
    status: "active",
    lastLoginAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  },
  organization: {
    id: 1,
    name: "Org",
    plan: "standard",
    status: "active",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  },
  expiresAt: "2026-01-15T00:00:00.000Z"
};

beforeEach(() => {
  setActivePinia(createPinia());
  vi.resetAllMocks();
});

describe("session auth state", () => {
  it("keeps a distinct checking state while restoring a valid session", async () => {
    const deferred: { resolve?: (value: SessionContext) => void } = {};
    vi.mocked(fetchMe).mockReturnValue(new Promise((resolve) => { deferred.resolve = resolve; }));
    const store = useSessionStore();
    const pending = store.refreshMe();
    expect(store.authState).toBe("checking");
    expect(store.loading).toBe(true);
    deferred.resolve?.(context);
    await expect(pending).resolves.toBe(true);
    expect(store.authState).toBe("authenticated");
    expect(store.isAuthenticated).toBe(true);
    expect(store.loading).toBe(false);
  });

  it("treats only 401 as anonymous", async () => {
    vi.mocked(fetchMe).mockRejectedValue(Object.assign(new Error("Unauthorized"), { status: 401 }));
    const store = useSessionStore();
    await expect(store.refreshMe()).resolves.toBe(false);
    expect(store.authState).toBe("anonymous");
    expect(store.error).toBeNull();
  });

  it("surfaces network and server failures as unavailable instead of login", async () => {
    vi.mocked(fetchMe).mockRejectedValue(Object.assign(new Error("database unavailable"), { status: 500 }));
    const store = useSessionStore();
    await expect(store.refreshMe()).resolves.toBe(false);
    expect(store.authState).toBe("unavailable");
    expect(store.error).toBe("database unavailable");
    expect(store.isAuthenticated).toBe(false);
  });
});
