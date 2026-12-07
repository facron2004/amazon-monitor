import type { SessionContext } from "@amazon-monitor/shared";
import type { Request } from "express";

/**
 * Organization scope of an authenticated request — the single implementation used by the
 * route modules.
 *
 * The six local copies this replaces all ended with `?? 1`, i.e. an anonymous request
 * silently read/wrote **organization 1**. Production was protected by the global session
 * middleware, but two problems remained:
 *
 *  1. `NODE_ENV === "test"` lets anonymous requests through (`server.ts`), so a suite could
 *     "pass" against org 1 while never exercising authorization at all.
 *  2. The moment any route is registered outside the auth middleware, the fallback becomes
 *     a cross-tenant leak instead of a 401.
 *
 * Fail closed: no session → 401. Call sites are all `/api/*` handlers that already run
 * behind `sessionLoader` + the auth gate, so an authenticated request is unaffected.
 */
export function requireSessionContext(request: Request): SessionContext {
  const context = (request as Request & { sessionContext?: SessionContext }).sessionContext;
  if (!context) {
    throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  }
  return context;
}

/** Shorthand for the common `requireSessionContext(request).organization.id`. */
export function requireSessionOrganizationId(request: Request): number {
  return requireSessionContext(request).organization.id;
}
