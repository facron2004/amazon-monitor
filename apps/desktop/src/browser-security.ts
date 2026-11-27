import type { WebPreferences } from "electron";

export function createSecureWebPreferences(preload: string): WebPreferences {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    preload,
    sandbox: true,
    webSecurity: true,
  };
}

export function isAllowedRendererUrl(url: string, productionOrigin: string): boolean {
  try {
    const candidate = new URL(url);
    return candidate.origin === productionOrigin || candidate.protocol === "devtools:";
  } catch {
    return false;
  }
}

/** IPC may only be invoked by the application renderer, never by DevTools. */
export function isTrustedRendererUrl(url: string, productionOrigin: string): boolean {
  try {
    return new URL(url).origin === productionOrigin;
  } catch {
    return false;
  }
}

/** Redirect chains are bounded so a loop cannot spin forever or flood fetch. */
const MAX_EXTERNAL_REDIRECT_HOPS = 5;

export async function resolveExternalUrl(
  url: string,
  rendererOrigin: string,
): Promise<string | null> {
  let current = url;
  for (let hop = 0; hop < MAX_EXTERNAL_REDIRECT_HOPS; hop += 1) {
    try {
      const candidate = new URL(current);
      if (candidate.origin !== rendererOrigin) {
        return candidate.protocol === "http:" || candidate.protocol === "https:"
          ? candidate.href
          : null;
      }
      if (!candidate.pathname.includes("/open") && !candidate.pathname.includes("/link")) {
        return null;
      }
      const response = await fetch(current, { redirect: "manual" });
      const location = response.headers.get("location");
      if (!location) return null;
      current = location;
    } catch {
      return null;
    }
  }
  return null;
}
