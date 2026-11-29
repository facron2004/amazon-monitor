import { createSSRApp, ref } from "vue";
import { renderToString } from "vue/server-renderer";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { nextAuthMode, nextAuthTabTarget } from "./auth-dialog-a11y";
import Toast from "./Toast.vue";
import { claimInFlight } from "./agent-action-task-guard";
import { useToast } from "../composables/useToast";

const componentDir = fileURLToPath(new URL(".", import.meta.url));

function readComponent(name: string): string {
  return readFileSync(componentDir + name, "utf8");
}

function relativeLuminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const channels = [value >> 16, (value >> 8) & 255, value & 255].map((channel) => {
    const scaled = channel / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(foreground: string, background: string): number {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

describe("toast announcements", () => {
  it("keeps success and danger messages on separate live regions", async () => {
    const { toasts } = useToast();
    toasts.value = [
      { id: 1, message: "采集已完成", type: "success" },
      { id: 2, message: "登录失败", type: "danger" },
      { id: 3, message: "即将消失", type: "success", fadingOut: true }
    ];

    const html = await renderToString(createSSRApp(Toast));
    const polite = html.match(/aria-live="polite"[^>]*>([^<]*)</)?.[1];
    const assertive = html.match(/aria-live="assertive"[^>]*>([^<]*)</)?.[1];

    expect(polite).toBe("采集已完成");
    expect(assertive).toBe("登录失败");
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-hidden="true"');
    toasts.value = [];
  });
});

describe("auth dialog", () => {
  const source = readComponent("AuthModal.vue");

  it("labels the dialog and both fields, and moves the initial focus to the username", () => {
    expect(source).toContain('role="dialog"');
    expect(source).toContain('aria-modal="true"');
    expect(source).toContain(':aria-labelledby="titleId"');
    expect(source).toContain('const titleId = "auth-dialog-title";');
    expect(source).toContain(':id="titleId"');
    expect(source).toContain('for="auth-username"');
    expect(source).toContain('id="auth-username"');
    expect(source).toContain('for="auth-password"');
    expect(source).toContain('id="auth-password"');
    expect(source).not.toContain("autofocus");
    expect(source).toContain("username.focus()");
  });

  it("exposes the error to both fields and wraps Tab at either edge", () => {
    expect(source).toContain(':aria-describedby="authError ? \'auth-error\' : undefined"');
    expect(source).toContain('id="auth-error"');
    expect(source).toContain('role="alert"');
    expect(nextAuthTabTarget(2, 3, false)).toBe(0);
    expect(nextAuthTabTarget(0, 3, true)).toBe(2);
    expect(nextAuthTabTarget(1, 3, false)).toBeNull();
    expect(nextAuthTabTarget(-1, 3, false)).toBe(0);
    expect(nextAuthMode("login", "ArrowRight")).toBe("register");
    expect(nextAuthMode("register", "ArrowLeft")).toBe("login");
    expect(nextAuthMode("register", "Home")).toBe("login");
  });
});

describe("read-only notice", () => {
  it("keeps the notice text above the 4.5:1 body-text contrast floor", () => {
    const source = readComponent("ReadOnlyNotice.vue");
    const tokensCss = readFileSync(
      fileURLToPath(new URL("../styles/tokens.css", import.meta.url)),
      "utf8",
    );
    // Both color and background are token references — resolve each from
    // tokens.css so the contrast check works against the real rendered value.
    const resolveToken = (property: "color" | "background"): string | undefined => {
      const token = source.match(new RegExp(`${property}:\\s*var\\((--[a-z-]+)\\)`, "i"))?.[1];
      if (!token) return undefined;
      return tokensCss.match(new RegExp(`${token}:\\s*(#[0-9a-f]{6})`, "i"))?.[1];
    };
    const color = resolveToken("color") ?? source.match(/color:\s*(#[0-9a-f]{6})/i)?.[1];
    const background = resolveToken("background") ?? source.match(/background:\s*(#[0-9a-f]{6})/i)?.[1];
    const fontSize = Number(source.match(/font-size:\s*(\d+)px/)?.[1]);

    expect(color).toBeTruthy();
    expect(background).toBeTruthy();
    expect(fontSize).toBeGreaterThanOrEqual(14);
    expect(contrastRatio(color!, background!)).toBeGreaterThanOrEqual(4.5);
    expect(source).toContain('role="status"');
    expect(source).toContain('aria-hidden="true"');
  });
});

describe("agent action task button", () => {
  it("rejects a second submission while the first request is still in flight", () => {
    const creating = ref(false);
    expect(claimInFlight(creating)).toBe(true);
    expect(creating.value).toBe(true);
    expect(claimInFlight(creating)).toBe(false);
    creating.value = false;
    expect(claimInFlight(creating)).toBe(true);
  });

  it("disables the control and marks it busy while creating", () => {
    const source = readComponent("AgentActionTaskButton.vue");
    expect(source).toContain(":disabled=\"creating\"");
    expect(source).toContain(":aria-busy=\"creating\"");
    expect(source).toContain("if (!claimInFlight(creating)) return;");
  });
});
