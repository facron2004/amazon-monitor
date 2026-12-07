import { beforeEach, describe, expect, it } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { SessionContext, UserRole } from "@amazon-monitor/shared";
import { useSessionStore } from "../stores/session";
import { useVisibleTabs } from "./useVisibleTabs";

function setRole(role: UserRole): void {
  const context: SessionContext = {
    user: {
      id: 1,
      orgId: 1,
      username: role,
      role,
      displayName: null,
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
  useSessionStore().setContext(context);
}

beforeEach(() => setActivePinia(createPinia()));

describe("visible tabs", () => {
  it("uses the same capability boundary for profit and ads", () => {
    setRole("viewer");
    const viewer = useVisibleTabs();
    expect(viewer.canAccessTab("profit")).toBe(false);
    expect(viewer.canAccessTab("ads")).toBe(false);
    expect(viewer.canAccessTab("keywords")).toBe(true);
    expect(viewer.visibleTabs.value.some((tab) => tab.key === "profit")).toBe(false);
  });

  it("allows admins to access every main view", () => {
    setRole("admin");
    const admin = useVisibleTabs();
    expect(admin.canAccessTab("profit")).toBe(true);
    expect(admin.canAccessTab("ads")).toBe(true);
    expect(admin.visibleTabs.value).toHaveLength(22);
  });
});
