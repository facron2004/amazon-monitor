/**
 * Validation for IPC payloads coming from the renderer.
 *
 * These live outside `main.ts` so they can be unit tested: `main.ts` imports
 * `electron` at module load, which is not available in the Vitest environment.
 * Everything here is pure and throws on invalid input — the IPC handlers only
 * translate the throw into a rejected `ipcMain.handle` promise.
 */

import type { AgentModelConnectionInput } from "@amazon-monitor/shared";

/** Windows reserves these device names regardless of extension (`CON.txt` is a device). */
const WINDOWS_DEVICE_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Strip characters Windows and macOS reject in file names, collapse the trailing
 * dots/spaces Windows silently drops, and refuse reserved device names. The
 * result is only ever used as the *suggested* name in a save dialog, but a name
 * like `CON` there makes the dialog fail or write to a device.
 */
export function sanitizeExportFileName(raw: string): string {
  const stripped = raw
    // Control characters are invalid in file names on every platform.
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 120);
  if (!stripped || /^\.+$/.test(stripped)) return "";
  return WINDOWS_DEVICE_NAMES.test(stripped) ? `_${stripped}` : stripped;
}

export interface ExportRequest {
  content: string;
  suggestedName: string;
}

export function parseExportRequest(value: unknown): ExportRequest {
  if (!isRecord(value) || typeof value.content !== "string" || typeof value.suggestedName !== "string") {
    throw new Error("Invalid export request");
  }
  const suggestedName = sanitizeExportFileName(value.suggestedName);
  if (!suggestedName) throw new Error("Invalid export filename");
  return { content: value.content, suggestedName };
}

export interface ModelConnectionInput extends Omit<AgentModelConnectionInput, "id" | "baseUrl" | "fallbackModel" | "apiKey"> {
  id?: string;
  baseUrl: string | null;
  fallbackModel: string | null;
  apiKey: string | null;
}

const PROVIDERS = ["openai", "openai-compatible", "chatgpt-oauth"] as const;
const API_MODES = ["responses", "chat-completions"] as const;
const MAX_TEXT_LENGTH = 512;

/**
 * `baseUrl` is operator-supplied and later receives the API key, so only plain
 * http(s) endpoints are accepted: no `file:`/`javascript:`/`data:` scheme, and
 * no `user:pass@` credentials (the runtime would send them, and they leak into
 * logs). Trailing slashes are kept — request building handles them.
 */
export function normalizeModelBaseUrl(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw !== "string") throw new Error("Invalid model base URL");
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid model base URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Model base URL must be http(s)");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Model base URL must not embed credentials");
  }
  return trimmed;
}

export function parseModelConnectionInput(value: unknown): ModelConnectionInput {
  if (!isRecord(value)) throw new Error("Invalid model connection");
  const provider = value.provider;
  const apiMode = value.apiMode;
  if (
    !PROVIDERS.includes(provider as (typeof PROVIDERS)[number])
    || !API_MODES.includes(apiMode as (typeof API_MODES)[number])
    || typeof value.name !== "string"
    || typeof value.primaryModel !== "string"
    || !value.name.trim()
    || !value.primaryModel.trim()
  ) {
    throw new Error("Invalid model connection");
  }
  if (value.name.length > MAX_TEXT_LENGTH || value.primaryModel.length > MAX_TEXT_LENGTH) {
    throw new Error("Invalid model connection");
  }
  return {
    id: typeof value.id === "string" && value.id ? value.id : undefined,
    name: value.name.trim(),
    provider: provider as ModelConnectionInput["provider"],
    apiMode: apiMode as ModelConnectionInput["apiMode"],
    baseUrl: normalizeModelBaseUrl(value.baseUrl),
    primaryModel: value.primaryModel.trim(),
    fallbackModel: typeof value.fallbackModel === "string" && value.fallbackModel.trim()
      ? value.fallbackModel.trim()
      : null,
    reasoningEnabled: value.reasoningEnabled === true,
    apiKey: typeof value.apiKey === "string" && value.apiKey ? value.apiKey : null
  };
}

/** The OAuth flow only ever opens these hosts; anything else is a phishing vector. */
export function assertOAuthUrl(value: string): void {
  const url = new URL(value);
  if (url.protocol !== "https:" || !["chatgpt.com", "auth.openai.com"].includes(url.hostname)) {
    throw new Error("OAuth returned an untrusted authorization URL");
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
