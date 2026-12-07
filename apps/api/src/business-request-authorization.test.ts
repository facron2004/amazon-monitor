import { USER_ROLES, hasBusinessCapability, type UserRole } from "@amazon-monitor/shared";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canModifyBusinessRequest,
  requiredBusinessCapability,
  resolveBusinessAuthorization,
  type BusinessRequest
} from "./business-request-authorization.js";

const collectionOperations: readonly BusinessRequest[] = [
  { method: "POST", path: "/api/collect/run" },
  { method: "POST", path: "/api/collectors/run" },
  { method: "POST", path: "/api/categories/collect/run" },
  { method: "POST", path: "/api/categories/12/collect" },
  { method: "POST", path: "/api/data-sources/12/sync" },
  { method: "DELETE", path: "/api/collectors/detail-retries/B0COOLDOWN" }
];

const collectionRoles: readonly UserRole[] = ["admin", "manager", "operator"];
const nonCollectionRoles: readonly UserRole[] = ["ads_operator", "product_researcher", "viewer", "developer"];

const workflowRoles = USER_ROLES.filter((role) => hasBusinessCapability(role, "manage_workflow"));
const readOnlyRoles = USER_ROLES.filter((role) => !hasBusinessCapability(role, "manage_workflow"));

const adminOnly: readonly UserRole[] = ["admin"];
const adminOperator: readonly UserRole[] = ["admin", "operator"];

/**
 * `/api/events…` is the alias prefix for `/api/insight-events…`: routes/insight-events.ts
 * registers the same handlers under both prefixes. The capability map has to answer
 * identically for both, otherwise one client gets 200 and another gets 403 for the
 * same business action.
 */
const eventAliasActions: ReadonlyArray<{ action: string; method: "POST" | "GET" }> = [
  { action: "acknowledge", method: "POST" },
  { action: "ignore", method: "POST" },
  { action: "convert-to-task", method: "POST" },
];

function eventRequest(prefix: string, action: string, method: "POST" | "GET"): BusinessRequest {
  return { method, path: `${prefix}/evt-2026-07-18/${action}` };
}

/**
 * `/api/category-products/:asin/open` is the BSR-category twin of
 * `/api/competitors/:asin/open`; both live in routes/competitors.ts and both are
 * capability-gated GETs (every path ending in `/open` is).
 */
const openRedirectPaths = [
  "/api/competitors/B0ABCDEFGH/open",
  "/api/category-products/B0ABCDEFGH/open",
] as const;

/**
 * Freeze of the role sets produced by the OLD `role === "admin" || role === "operator"`
 * fallback (51 write routes reached it; the three `/api/auth/*` entries are pre-login
 * endpoints handled by the session middleware, so the 48 below are the business writes).
 *
 * Every row is a regression guard: the explicit policy table in
 * `business-request-authorization.ts` must keep answering exactly this set. The single
 * intentional change is `POST /api/users`, which moved from the accidental
 * `admin|operator` default to `manage_users` (admin-only). No role gained access.
 */
const legacyFallbackRoleSets: ReadonlyArray<readonly [string, string, readonly UserRole[]]> = [
  // Agent OS (24) — unchanged: admin|operator.
  ["POST", "/api/agent-os/actions", adminOperator],
  ["PATCH", "/api/agent-os/actions/42", adminOperator],
  ["POST", "/api/agent-os/actions/42/execute", adminOperator],
  ["POST", "/api/agent-os/actions/42/verify", adminOperator],
  ["POST", "/api/agent-os/decisions", adminOperator],
  ["PATCH", "/api/agent-os/decisions/42", adminOperator],
  ["DELETE", "/api/agent-os/decisions/42", adminOperator],
  ["POST", "/api/agent-os/experiments", adminOperator],
  ["PATCH", "/api/agent-os/experiments/42", adminOperator],
  ["DELETE", "/api/agent-os/experiments/42", adminOperator],
  ["POST", "/api/agent-os/goals", adminOperator],
  ["PATCH", "/api/agent-os/goals/42", adminOperator],
  ["POST", "/api/agent-os/memory", adminOperator],
  ["PATCH", "/api/agent-os/memory/42", adminOperator],
  ["POST", "/api/agent-os/opportunities", adminOperator],
  ["PATCH", "/api/agent-os/opportunities/42", adminOperator],
  ["DELETE", "/api/agent-os/opportunities/42", adminOperator],
  ["PATCH", "/api/agent-os/signals/42", adminOperator],
  ["POST", "/api/agent-os/signals/42/investigate", adminOperator],
  ["POST", "/api/agent-os/supervisor/plan", adminOperator],
  ["POST", "/api/agent-os/workflows/execute", adminOperator],
  ["POST", "/api/agent-os/workflows/runs", adminOperator],
  ["PATCH", "/api/agent-os/workflows/runs/42", adminOperator],
  ["POST", "/api/agent-os/workflows/runs/42/resume", adminOperator],
  // Legacy agent runtime (7) — unchanged: admin|operator.
  ["POST", "/api/agent/actions/42/approve", adminOperator],
  ["POST", "/api/agent/actions/42/reject", adminOperator],
  ["POST", "/api/agent/actions/42/modify", adminOperator],
  ["POST", "/api/agent/actions/42/execute", adminOperator],
  ["POST", "/api/agent/runs/42/cancel", adminOperator],
  ["POST", "/api/agent/sessions", adminOperator],
  ["POST", "/api/agent/sessions/42/runs", adminOperator],
  // Keyword catalogue (4) — unchanged.
  ["POST", "/api/keywords", adminOperator],
  ["PATCH", "/api/keywords/42", adminOperator],
  ["PUT", "/api/keywords/42", adminOperator],
  ["DELETE", "/api/keywords/42", adminOperator],
  // Category catalogue (3) — unchanged.
  ["POST", "/api/categories", adminOperator],
  ["PATCH", "/api/categories/42", adminOperator],
  ["DELETE", "/api/categories/42", adminOperator],
  // Owned products (3) — unchanged.
  ["POST", "/api/products", adminOperator],
  ["PATCH", "/api/products/42", adminOperator],
  ["POST", "/api/products/42/metrics", adminOperator],
  // Product-scoped inventory / profit / listing / review writes (5) — unchanged.
  ["POST", "/api/products/42/inventory-plan/task", adminOperator],
  ["POST", "/api/products/42/inventory-setting", adminOperator],
  ["POST", "/api/products/42/profit-plan/task", adminOperator],
  ["POST", "/api/products/42/listing-snapshots", adminOperator],
  ["POST", "/api/products/42/reviews", adminOperator],
  // Alert lifecycle (1) — unchanged.
  ["PATCH", "/api/alerts/42/status", adminOperator],
  // Tightened: `manage_users` is admin-only, so the role set is unchanged too.
  ["POST", "/api/users", adminOnly]
];

function allowedRoles(request: BusinessRequest): readonly UserRole[] {
  return USER_ROLES.filter((role) => canModifyBusinessRequest(role, request));
}

/**
 * Every `app.<method>("…")` registration in `routes/**` — the same scan
 * `scripts/verify-openapi-route-coverage.mjs` performs, kept local so the test has no
 * dependency on the root scripts workspace.
 */
const EXPRESS_ROUTE_PATTERN = /\bapp\.(get|post|put|patch|delete|options|head)\s*\(\s*(["'])([^"']+)\2/g;

interface RegisteredRoute {
  readonly method: string;
  readonly path: string;
  readonly source: string;
}

function registeredRoutes(): RegisteredRoute[] {
  const routeDir = fileURLToPath(new URL("./routes/", import.meta.url));
  const routes: RegisteredRoute[] = [];
  for (const entry of readdirSync(routeDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
    const source = readFileSync(`${routeDir}${entry.name}`, "utf8");
    for (const match of source.matchAll(EXPRESS_ROUTE_PATTERN)) {
      routes.push({
        method: (match[1] ?? "").toUpperCase(),
        path: match[3] ?? "",
        source: entry.name
      });
    }
  }
  return routes;
}

function concretePath(path: string): string {
  return path.replace(/:([A-Za-z0-9_]+)/g, "42");
}

describe("business request authorization", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(collectionOperations)("maps $method $path to manage_collection", (request) => {
    expect(requiredBusinessCapability(request)).toBe("manage_collection");
  });

  it.each(collectionRoles)("allows %s to submit every collection operation", (role) => {
    for (const request of collectionOperations) {
      expect(canModifyBusinessRequest(role, request)).toBe(true);
    }
  });

  it.each(nonCollectionRoles)("denies %s from every collection operation", (role) => {
    for (const request of collectionOperations) {
      expect(canModifyBusinessRequest(role, request)).toBe(false);
    }
  });

  it("keeps worker restart restricted to administrators", () => {
    const restartWorker: BusinessRequest = { method: "POST", path: "/api/collectors/worker-restart" };
    expect(canModifyBusinessRequest("admin", restartWorker)).toBe(true);
    for (const role of collectionRoles.filter((role) => role !== "admin")) {
      expect(canModifyBusinessRequest(role, restartWorker)).toBe(false);
    }
  });

  it("keeps data source configuration under manage_data_sources", () => {
    const createDataSource: BusinessRequest = { method: "POST", path: "/api/data-sources" };
    expect(canModifyBusinessRequest("admin", createDataSource)).toBe(true);
    expect(canModifyBusinessRequest("manager", createDataSource)).toBe(false);
  });

  it.each(eventAliasActions)(
    "maps POST /api/events/:id/$action exactly like POST /api/insight-events/:id/$action for every role",
    ({ action, method }) => {
      const canonical = eventRequest("/api/insight-events", action, method);
      const alias = eventRequest("/api/events", action, method);
      for (const role of USER_ROLES) {
        expect(canModifyBusinessRequest(role, alias)).toBe(canModifyBusinessRequest(role, canonical));
      }
    },
  );

  it("lets every manage_workflow role acknowledge an event through the /api/events alias", () => {
    expect(workflowRoles).toEqual(
      expect.arrayContaining(["admin", "manager", "operator", "ads_operator", "product_researcher"]),
    );
    for (const role of workflowRoles) {
      expect(canModifyBusinessRequest(role, eventRequest("/api/events", "acknowledge", "POST"))).toBe(true);
      expect(canModifyBusinessRequest(role, eventRequest("/api/events", "convert-to-task", "POST"))).toBe(true);
    }
  });

  it("still denies read-only roles on the /api/events alias", () => {
    expect(readOnlyRoles).toEqual(expect.arrayContaining(["viewer", "developer"]));
    for (const role of readOnlyRoles) {
      for (const action of ["acknowledge", "ignore", "convert-to-task"]) {
        expect(canModifyBusinessRequest(role, eventRequest("/api/events", action, "POST"))).toBe(false);
      }
    }
  });

  it.each(USER_ROLES)("maps both /open redirect endpoints identically for %s", (role) => {
    const [competitorOpen, categoryProductOpen] = openRedirectPaths;
    expect(canModifyBusinessRequest(role, { method: "GET", path: categoryProductOpen }))
      .toBe(canModifyBusinessRequest(role, { method: "GET", path: competitorOpen }));
  });

  it("allows competitor managers to open a category product on Amazon", () => {
    for (const role of USER_ROLES.filter((role) => hasBusinessCapability(role, "manage_competitors"))) {
      expect(canModifyBusinessRequest(role, { method: "GET", path: openRedirectPaths[1] })).toBe(true);
    }
  });
});

describe("explicit policy for the former admin|operator fallback", () => {
  it.each(legacyFallbackRoleSets)(
    "keeps the pre-refactor role set for %s %s",
    (method, path, expectedRoles) => {
      const resolution = resolveBusinessAuthorization({ method, path });
      expect(resolution.registered).toBe(true);
      expect(resolution.rule.startsWith("explicit:")).toBe(true);
      expect(allowedRoles({ method, path })).toEqual(expectedRoles);
    }
  );

  it("tightens POST /api/users to the manage_users capability (admin only)", () => {
    const request: BusinessRequest = { method: "POST", path: "/api/users" };
    const resolution = resolveBusinessAuthorization(request);
    expect(resolution.rule).toBe("explicit:users:manage_users");
    expect(resolution.policy).toEqual({ kind: "capability", capability: "manage_users" });
    expect(canModifyBusinessRequest("admin", request)).toBe(true);
    for (const role of USER_ROLES.filter((role) => role !== "admin")) {
      expect(canModifyBusinessRequest(role, request)).toBe(false);
    }
  });

  it("labels every former fallback endpoint with its business domain", () => {
    const domains = new Set(legacyFallbackRoleSets.map(([method, path]) => (
      resolveBusinessAuthorization({ method, path }).domain
    )));
    expect(domains).toEqual(new Set([
      "agent-os",
      "agent",
      "keywords",
      "categories",
      "products",
      "inventory",
      "profit",
      "listing-health",
      "review-voc",
      "alerts",
      "users"
    ]));
  });
});

describe("fail-closed for unregistered business writes", () => {
  it("denies an unregistered write for every role, including admin", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    warn.mockClear();
    const request: BusinessRequest = { method: "POST", path: "/api/not-registered-yet" };
    const resolution = resolveBusinessAuthorization(request);
    expect(resolution.registered).toBe(false);
    expect(resolution.rule).toBe("unregistered");
    for (const role of USER_ROLES) {
      expect(canModifyBusinessRequest(role, request)).toBe(false);
    }
    // One warn for the method+path no matter how many roles/attempts are denied.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("POST /api/not-registered-yet");
    expect(String(warn.mock.calls[0]?.[0])).toContain("unregistered business write");
  });

  it("warns once per method+path instead of on every denied request", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    warn.mockClear();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      canModifyBusinessRequest("admin", { method: "PATCH", path: "/api/unknown-domain/42" });
    }
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("keeps public pre-login endpoints reachable when the middleware asks", () => {
    for (const path of ["/api/auth/login", "/api/auth/register-first-user", "/api/auth/logout"]) {
      expect(resolveBusinessAuthorization({ method: "POST", path }).rule).toBe("public:auth-bootstrap");
      expect(canModifyBusinessRequest("viewer", { method: "POST", path })).toBe(true);
    }
  });
});

describe("every registered write route is explicitly classified", () => {
  const writeRoutes = registeredRoutes().filter((route) => (
    route.method !== "GET" && route.method !== "HEAD" && route.method !== "OPTIONS"
  ));

  it("scans a non-trivial number of routes", () => {
    expect(writeRoutes.length).toBeGreaterThan(120);
  });

  it.each(writeRoutes.map((route) => [`${route.method} ${route.path}`, route] as const))(
    "resolves a policy for %s",
    (_label, route) => {
      const request: BusinessRequest = { method: route.method, path: concretePath(route.path) };
      const resolution = resolveBusinessAuthorization(request);
      expect(resolution.registered, `${route.method} ${route.path} (${route.source}) has no policy`).toBe(true);
      expect(resolution.rule).not.toBe("unregistered");
      // Admins must never be locked out of a registered business write.
      expect(canModifyBusinessRequest("admin", request)).toBe(true);
    }
  );
});
