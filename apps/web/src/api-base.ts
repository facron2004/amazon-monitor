import { getSessionCacheNamespace, registerSessionBoundaryListener } from "./session-boundary";

const baseUrl = normalizeBaseUrl(import.meta.env.VITE_API_BASE?.trim() || "/api");
const DEFAULT_TIMEOUT_MS = 30_000;
const GET_CACHE_TTL_MS = 8_000;

interface CacheEntry {
  at: number;
  data: unknown;
}

const responseCache = new Map<string, CacheEntry>();
interface InflightRequest {
  controller: AbortController;
  promise: Promise<unknown>;
}

const inflightRequests = new Map<string, InflightRequest>();
const activeDownloadControllers = new Set<AbortController>();

export interface RequestOptions extends RequestInit {
  /** AbortSignal for request cancellation (e.g., when switching tabs) */
  signal?: AbortSignal;
  /** Request timeout in milliseconds, defaults to 30s */
  timeoutMs?: number;
}

export function setOptional(params: URLSearchParams, key: string, value: string | number | undefined | null): void {
  if (value !== undefined && value !== null && value !== "") {
    params.set(key, String(value));
  }
}

function normalizeBaseUrl(value: string): string {
  return value.endsWith("/") ? value.slice(0, -1) : value;
}

export function buildRequestUrl(path: string, base = baseUrl): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }
  const normalizedBase = normalizeBaseUrl(base);
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  if (!normalizedBase) {
    return normalizedPath;
  }
  if (normalizedBase.endsWith("/api") && normalizedPath.startsWith("/api/")) {
    return `${normalizedBase}${normalizedPath.slice("/api".length)}`;
  }
  return `${normalizedBase}${normalizedPath}`;
}

function cacheKey(path: string, init: RequestOptions | undefined, namespace: string): string | null {
  const method = (init?.method ?? "GET").toUpperCase();
  if (method !== "GET") return null;
  return `${namespace} ${method} ${path}`;
}

export function clearRequestCache(prefix?: string): void {
  if (!prefix) {
    for (const { controller } of inflightRequests.values()) {
      controller.abort();
    }
    for (const controller of activeDownloadControllers) {
      controller.abort();
    }
    responseCache.clear();
    inflightRequests.clear();
    return;
  }

  for (const key of responseCache.keys()) {
    if (key.includes(prefix)) responseCache.delete(key);
  }
  for (const [key, inflight] of inflightRequests) {
    if (key.includes(prefix)) {
      inflight.controller.abort();
      inflightRequests.delete(key);
    }
  }
}

registerSessionBoundaryListener(() => clearRequestCache());

function notifyUnauthorized(): void {
  const target = globalThis as typeof globalThis & {
    dispatchEvent?: (event: Event) => boolean;
    CustomEvent?: typeof CustomEvent;
  };
  if (typeof target.dispatchEvent !== "function" || typeof target.CustomEvent !== "function") return;
  target.dispatchEvent(new target.CustomEvent("amazon-monitor-unauthorized"));
}

function createSessionBoundaryAbortError(): Error {
  const error = new Error("The session changed before the request completed.");
  error.name = "AbortError";
  return error;
}

const NETWORK_ERROR_MESSAGE = "网络连接失败，请检查网络后重试";
const UNAUTHORIZED_ERROR_MESSAGE = "登录已失效，请重新登录";
const FORBIDDEN_ERROR_MESSAGE = "当前账号为只读角色，无权执行此操作。如需修改数据，请切换到运营或管理员账号。";
const TIMEOUT_ERROR_MESSAGE = "请求超时，请稍后重试";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readErrorMessage(value: unknown): string | null {
  if (!isRecord(value)) return null;
  const message = value.message;
  return typeof message === "string" && message.trim() ? message.trim() : null;
}

function looksLikeHtml(value: string): boolean {
  const trimmed = value.trimStart().toLowerCase();
  return trimmed.startsWith("<!doctype") || trimmed.startsWith("<html") || trimmed.startsWith("<");
}

async function readResponseErrorMessage(response: Response): Promise<string> {
  // 401/403 get role-specific Chinese copy: the raw backend message is an
  // English technical sentence that neither localizes nor explains the fix.
  if (response.status === 401) return UNAUTHORIZED_ERROR_MESSAGE;
  if (response.status === 403) return FORBIDDEN_ERROR_MESSAGE;
  const text = await response.text().catch(() => "");
  const trimmed = text.trim();
  if (!trimmed || looksLikeHtml(trimmed)) {
    return response.statusText.trim() || `请求失败（${response.status}）`;
  }
  try {
    return readErrorMessage(JSON.parse(trimmed)) ?? (response.statusText.trim() || `请求失败（${response.status}）`);
  } catch {
    return trimmed;
  }
}

function timeoutError(): Error {
  const error = new Error(TIMEOUT_ERROR_MESSAGE);
  error.name = "TimeoutError";
  return error;
}

/**
 * Wraps a non-2xx response into an Error that carries the HTTP status, so
 * callers can treat specific codes (e.g. 404 on delete = already gone)
 * differently from a real failure instead of matching on message text.
 */
function responseError(message: string, status: number): Error {
  const error = new Error(message) as Error & { status: number };
  error.status = status;
  return error;
}

/** Returns the HTTP status behind a failed request, or null for transport / timeout errors. */
export function requestErrorStatus(error: unknown): number | null {
  if (error instanceof Error) {
    const status = (error as Error & { status?: unknown }).status;
    if (typeof status === "number") return status;
  }
  return null;
}

function normalizeTransportError(error: unknown, timedOut: boolean): never {
  if (timedOut && isAbortError(error)) throw timeoutError();
  if (isAbortError(error)) throw error;
  if (error instanceof TypeError) throw new Error(NETWORK_ERROR_MESSAGE);
  throw error;
}

function assertCurrentSession(namespace: string): void {
  if (namespace !== getSessionCacheNamespace()) {
    throw createSessionBoundaryAbortError();
  }
}

export async function request<T>(path: string, init?: RequestOptions): Promise<T> {
  init?.signal?.throwIfAborted();
  const namespace = getSessionCacheNamespace();
  const key = cacheKey(path, init, namespace);
  if (key) {
    const cached = responseCache.get(key);
    if (cached && Date.now() - cached.at < GET_CACHE_TTL_MS) {
      return cached.data as T;
    }
    const inflight = inflightRequests.get(key);
    if (inflight && !inflight.controller.signal.aborted) {
      const result = await inflight.promise as T;
      init?.signal?.throwIfAborted();
      assertCurrentSession(namespace);
      return result;
    }
  }

  const timeoutMs = init?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const forwardAbort = () => controller.abort(init?.signal?.reason);
  init?.signal?.addEventListener("abort", forwardAbort, { once: true });

  try {
    const requestPromise = fetch(buildRequestUrl(path), {
      ...init,
      credentials: init?.credentials ?? "include",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {})
      }
    }).then(async (response) => {
      controller.signal.throwIfAborted();
      assertCurrentSession(namespace);
      if (!response.ok) {
        if (response.status === 401) {
          notifyUnauthorized();
        }
        throw responseError(await readResponseErrorMessage(response), response.status);
      }

      if (response.status === 204) {
        return undefined as T;
      }

      return (await response.json()) as T;
    }).then((result) => {
      controller.signal.throwIfAborted();
      assertCurrentSession(namespace);
      if (key) responseCache.set(key, { at: Date.now(), data: result });
      return result;
    });

    if (key) {
      inflightRequests.set(key, {
        controller,
        promise: requestPromise as Promise<unknown>
      });
    }

    return await requestPromise;
  } catch (error) {
    return normalizeTransportError(error, timedOut);
  } finally {
    clearTimeout(timeoutId);
    init?.signal?.removeEventListener("abort", forwardAbort);
    if (key && inflightRequests.get(key)?.controller === controller) {
      inflightRequests.delete(key);
    }
  }
}

export async function downloadFile(path: string, filename: string): Promise<void> {
  const namespace = getSessionCacheNamespace();
  const controller = new AbortController();
  activeDownloadControllers.add(controller);
  try {
    const response = await fetch(buildRequestUrl(path), {
      credentials: "include",
      signal: controller.signal
    });
    if (!response.ok) {
      if (response.status === 401) {
        notifyUnauthorized();
      }
      throw new Error(await readResponseErrorMessage(response));
    }

    const blobUrl = URL.createObjectURL(await response.blob());
    assertCurrentSession(namespace);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = filename;
    document.body.appendChild(link);
    try {
      link.click();
    } finally {
      link.remove();
      URL.revokeObjectURL(blobUrl);
    }
  } finally {
    activeDownloadControllers.delete(controller);
  }
}

/**
 * Returns true when the given error is a request-cancellation error raised by
 * an AbortController. Use this in catch blocks to decide whether to swallow the
 * error silently (because a newer request superseded this one) vs surface it.
 */
export function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  return false;
}

/**
 * Helper to skip `null`/`undefined` signals and `undefined` option objects when
 * passing them through call sites. Avoids the boilerplate of:
 *   api.fetchX(args, signal ? { signal } : undefined)
 * in every callsite.
 */
export function withSignal(signal: AbortSignal | undefined): { signal: AbortSignal } | undefined {
  return signal ? { signal } : undefined;
}
