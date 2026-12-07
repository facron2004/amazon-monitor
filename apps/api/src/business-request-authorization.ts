import { hasBusinessCapability, type BusinessCapability, type UserRole } from "@amazon-monitor/shared";

export interface BusinessRequest {
  method: string;
  path: string;
}

/**
 * The policy that guards one business request.
 *
 * - `capability`: the shared role→capability matrix decides (`packages/shared/src/types-identity.ts`).
 * - `roles`: an explicit, frozen role allow-list. Used by the endpoints that used to be
 *   covered by the silent `role === "admin" || role === "operator"` fallback.
 * - `authenticated`: any signed-in session (read-only POSTs such as the review search).
 * - `public`: reachable before login; the middleware whitelist already lets these through.
 */
export type BusinessPolicy =
  | { readonly kind: "capability"; readonly capability: BusinessCapability }
  | { readonly kind: "roles"; readonly roles: readonly UserRole[] }
  | { readonly kind: "authenticated" }
  | { readonly kind: "public" };

export interface BusinessPolicyResolution {
  readonly registered: boolean;
  readonly policy: BusinessPolicy | null;
  /** Stable identifier of the deciding rule — used by tests and by the audit report. */
  readonly rule: string;
  /** Business domain of the endpoint (only meaningful for explicit rules). */
  readonly domain: string | null;
}

const collectionWritePaths: readonly RegExp[] = [
  /^\/api\/collect\/run$/,
  /^\/api\/collectors\/run$/,
  /^\/api\/collectors\/jobs\/\d+\/(?:cancel|retry)$/,
  /^\/api\/categories\/collect\/run$/,
  /^\/api\/categories\/\d+\/collect$/,
  /^\/api\/data-sources\/\d+\/sync$/,
  /^\/api\/collectors\/task-logs\/prune$/,
  /^\/api\/collectors\/screenshots\/prune$/
];

/** Deleting collection state (e.g. releasing a detail-page cooldown) is a collection write. */
const collectionDeletePaths: readonly RegExp[] = [
  /^\/api\/collectors\/detail-retries\/[A-Za-z0-9]+$/
];

/**
 * Endpoints that used to fall through to the process-wide
 * `role === "admin" || role === "operator"` default.
 *
 * `admin|operator` is kept verbatim (no role gained or lost access) so the refactor is
 * behaviour-preserving, but it is now an explicit per-endpoint decision instead of an
 * accidental catch-all. Widening e.g. the Agent/Agent-OS writes to `manage_workflow`
 * (admin/manager/operator/ads_operator/product_researcher) is a product decision and is
 * deliberately NOT done here — see `docs/code-review/api-p2.md`.
 *
 * Any write endpoint that is not listed below AND does not match one of the capability
 * branches in `resolveBusinessAuthorization()` is rejected (fail-closed) with a warn log,
 * so a new route cannot silently inherit a policy. The rule table is content-addressed by
 * `(method, path)`; `business-request-authorization.test.ts` additionally scans
 * `routes/**` and fails when a registered write route is missing from the table.
 */
interface ExplicitRoleRule {
  readonly domain: string;
  readonly method: string;
  readonly path: RegExp;
}

const ADMIN_OPERATOR: readonly UserRole[] = ["admin", "operator"];
const ADMIN_ONLY: readonly UserRole[] = ["admin"];

const EXPLICIT_ADMIN_OPERATOR_RULES: readonly ExplicitRoleRule[] = [
  // Agent OS — the autonomous operator console. Today only admin/operator may drive it.
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/actions$/ },
  { domain: "agent-os", method: "PATCH", path: /^\/api\/agent-os\/actions\/[^/]+$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/actions\/[^/]+\/execute$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/actions\/[^/]+\/verify$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/decisions$/ },
  { domain: "agent-os", method: "PATCH", path: /^\/api\/agent-os\/decisions\/[^/]+$/ },
  { domain: "agent-os", method: "DELETE", path: /^\/api\/agent-os\/decisions\/[^/]+$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/experiments$/ },
  { domain: "agent-os", method: "PATCH", path: /^\/api\/agent-os\/experiments\/[^/]+$/ },
  { domain: "agent-os", method: "DELETE", path: /^\/api\/agent-os\/experiments\/[^/]+$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/goals$/ },
  { domain: "agent-os", method: "PATCH", path: /^\/api\/agent-os\/goals\/[^/]+$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/memory$/ },
  { domain: "agent-os", method: "PATCH", path: /^\/api\/agent-os\/memory\/[^/]+$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/opportunities$/ },
  { domain: "agent-os", method: "PATCH", path: /^\/api\/agent-os\/opportunities\/[^/]+$/ },
  { domain: "agent-os", method: "DELETE", path: /^\/api\/agent-os\/opportunities\/[^/]+$/ },
  { domain: "agent-os", method: "PATCH", path: /^\/api\/agent-os\/signals\/[^/]+$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/signals\/[^/]+\/investigate$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/supervisor\/plan$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/workflows\/execute$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/workflows\/runs$/ },
  { domain: "agent-os", method: "PATCH", path: /^\/api\/agent-os\/workflows\/runs\/[^/]+$/ },
  { domain: "agent-os", method: "POST", path: /^\/api\/agent-os\/workflows\/runs\/[^/]+\/resume$/ },
  // Legacy agent runtime — approvals and run control stay admin/operator only.
  { domain: "agent", method: "POST", path: /^\/api\/agent\/actions\/[^/]+\/approve$/ },
  { domain: "agent", method: "POST", path: /^\/api\/agent\/actions\/[^/]+\/execute$/ },
  { domain: "agent", method: "POST", path: /^\/api\/agent\/actions\/[^/]+\/modify$/ },
  { domain: "agent", method: "POST", path: /^\/api\/agent\/actions\/[^/]+\/reject$/ },
  { domain: "agent", method: "POST", path: /^\/api\/agent\/runs\/[^/]+\/cancel$/ },
  { domain: "agent", method: "POST", path: /^\/api\/agent\/sessions$/ },
  { domain: "agent", method: "POST", path: /^\/api\/agent\/sessions\/[^/]+\/runs$/ },
  // Keyword monitor catalogue — `/api/collect/run` is a separate `manage_collection` write.
  { domain: "keywords", method: "POST", path: /^\/api\/keywords$/ },
  { domain: "keywords", method: "PATCH", path: /^\/api\/keywords\/[^/]+$/ },
  { domain: "keywords", method: "PUT", path: /^\/api\/keywords\/[^/]+$/ },
  { domain: "keywords", method: "DELETE", path: /^\/api\/keywords\/[^/]+$/ },
  // Category monitor catalogue — `/api/categories/:id/collect` and `collect/run` stay
  // under `manage_collection`.
  { domain: "categories", method: "POST", path: /^\/api\/categories$/ },
  { domain: "categories", method: "PATCH", path: /^\/api\/categories\/[^/]+$/ },
  { domain: "categories", method: "DELETE", path: /^\/api\/categories\/[^/]+$/ },
  // Owned-product catalogue and its per-product measurements.
  { domain: "products", method: "POST", path: /^\/api\/products$/ },
  { domain: "products", method: "PATCH", path: /^\/api\/products\/[^/]+$/ },
  { domain: "products", method: "POST", path: /^\/api\/products\/[^/]+\/metrics$/ },
  // Inventory / profit / listing-health / review-VOC writes that hang off a product.
  { domain: "inventory", method: "POST", path: /^\/api\/products\/[^/]+\/inventory-plan\/task$/ },
  { domain: "inventory", method: "POST", path: /^\/api\/products\/[^/]+\/inventory-setting$/ },
  { domain: "profit", method: "POST", path: /^\/api\/products\/[^/]+\/profit-plan\/task$/ },
  { domain: "listing-health", method: "POST", path: /^\/api\/products\/[^/]+\/listing-snapshots$/ },
  { domain: "review-voc", method: "POST", path: /^\/api\/products\/[^/]+\/reviews$/ },
  // Alert lifecycle.
  { domain: "alerts", method: "PATCH", path: /^\/api\/alerts\/[^/]+\/status$/ }
];

/**
 * Previously the same fallback covered `POST /api/users`; it is now tightened to the
 * `manage_users` capability (admin-only, and the role matrix already declared it).
 * The handler keeps its own `requireRole("admin")` as the second gate.
 */
const EXPLICIT_CAPABILITY_RULES: readonly (ExplicitRoleRule & { readonly capability: BusinessCapability })[] = [
  { domain: "users", method: "POST", path: /^\/api\/users$/, capability: "manage_users" },
  { domain: "users", method: "PATCH", path: /^\/api\/users\/[^/]+$/, capability: "manage_users" }
];

/**
 * Endpoints whose access is decided before a session exists. Grouping them here keeps the
 * "every registered write route is classified" invariant honest without pretending they
 * are business writes: the session middleware short-circuits them (public whitelist or an
 * explicit `requiresBusinessCapability` exemption) and never asks for a business policy.
 */
const PUBLIC_RULES: readonly ExplicitRoleRule[] = [
  { domain: "auth-bootstrap", method: "POST", path: /^\/api\/auth\/login$/ },
  { domain: "auth-bootstrap", method: "POST", path: /^\/api\/auth\/register-first-user$/ },
  { domain: "auth-bootstrap", method: "POST", path: /^\/api\/auth\/logout$/ }
];

const UNREGISTERED_WARN_LIMIT = 100;
const warnedUnregisteredRequests = new Set<string>();

export function requiredBusinessCapability(request: BusinessRequest): BusinessCapability | null {
  if (request.method === "POST" && collectionWritePaths.some((path) => path.test(request.path))) {
    return "manage_collection";
  }
  if (request.method === "DELETE" && collectionDeletePaths.some((path) => path.test(request.path))) {
    return "manage_collection";
  }
  return null;
}

function capabilityPolicy(capability: BusinessCapability): BusinessPolicy {
  return { kind: "capability", capability };
}

function registered(policy: BusinessPolicy, rule: string, domain: string | null = null): BusinessPolicyResolution {
  return { registered: true, policy, rule, domain };
}

function unregistered(): BusinessPolicyResolution {
  return { registered: false, policy: null, rule: "unregistered", domain: null };
}

function matchExplicitRule(request: BusinessRequest): BusinessPolicyResolution | null {
  for (const rule of EXPLICIT_ADMIN_OPERATOR_RULES) {
    if (rule.method === request.method && rule.path.test(request.path)) {
      return registered({ kind: "roles", roles: ADMIN_OPERATOR }, `explicit:${rule.domain}:admin|operator`, rule.domain);
    }
  }
  for (const rule of EXPLICIT_CAPABILITY_RULES) {
    if (rule.method === request.method && rule.path.test(request.path)) {
      return registered(capabilityPolicy(rule.capability), `explicit:${rule.domain}:${rule.capability}`, rule.domain);
    }
  }
  for (const rule of PUBLIC_RULES) {
    if (rule.method === request.method && rule.path.test(request.path)) {
      return registered({ kind: "public" }, `public:${rule.domain}`, rule.domain);
    }
  }
  return null;
}

/**
 * Resolve the policy for a business request without deciding access.
 *
 * Everything registered on the app keeps the exact policy it had before the explicit
 * table existed; the only change is that an unknown write request is now reported as
 * `registered: false` instead of silently inheriting `admin|operator`.
 */
export function resolveBusinessAuthorization(request: BusinessRequest): BusinessPolicyResolution {
  if (request.method === "POST" && request.path === "/api/review-documents/search") {
    return registered({ kind: "authenticated" }, "scheme:review-search-read-only-post");
  }
  if (request.path.startsWith("/api/review-documents") || request.path.startsWith("/api/review-insights")) {
    return registered(capabilityPolicy("manage_data_sources"), "branch:review-documents");
  }
  if (request.method === "POST" && request.path === "/api/collectors/worker-restart") {
    return registered({ kind: "roles", roles: ADMIN_ONLY }, "special:worker-restart-admin-only");
  }

  const capability = requiredBusinessCapability(request);
  if (capability) {
    return registered(capabilityPolicy(capability), `collection:${capability}`);
  }

  if (request.path.endsWith("/profit-setting")) {
    return registered(capabilityPolicy("manage_profit"), "branch:profit-setting");
  }
  if (
    request.path.startsWith("/api/ads")
    || request.path === "/api/ai/analyze-ads"
  ) {
    return registered(capabilityPolicy("manage_ads"), "branch:ads");
  }
  if (
    request.path.startsWith("/api/competitors")
    || request.path.startsWith("/api/asin-watch-states")
    // `/api/category-products/:asin/open` is the BSR-category twin of
    // `/api/competitors/:asin/open` (both handlers live in routes/competitors.ts)
    // and performs the same "open the Amazon product page" action, so it must map
    // to the same capability instead of falling through to the admin|operator
    // default. Without this, manager / product_researcher get a 403 on the
    // category-product view while the identical competitor-pool action works.
    || request.path.startsWith("/api/category-products")
  ) {
    return registered(capabilityPolicy("manage_competitors"), "branch:competitors");
  }
  if (request.path === "/api/ai/analyze-competitor") {
    return registered(capabilityPolicy("manage_competitors"), "branch:analyze-competitor");
  }
  if (request.path === "/api/ai/create-report") {
    return registered(capabilityPolicy("manage_reports"), "branch:create-report");
  }
  if (request.path.startsWith("/api/ai")) {
    return registered(capabilityPolicy("manage_workflow"), "branch:ai");
  }
  if (request.path.startsWith("/api/data-sources") || request.path.startsWith("/api/stores")) {
    return registered(capabilityPolicy("manage_data_sources"), "branch:data-sources");
  }
  if (request.path.startsWith("/api/promotions")) {
    return registered(capabilityPolicy("manage_workflow"), "branch:promotions");
  }
  if (request.path.startsWith("/api/reports")) {
    return registered(capabilityPolicy("manage_reports"), "branch:reports");
  }
  if (request.path.startsWith("/api/notifications")) {
    return registered(capabilityPolicy("manage_reports"), "branch:notifications");
  }
  if (request.path.startsWith("/api/rules")) {
    return registered(capabilityPolicy("manage_rules"), "branch:rules");
  }
  if (
    request.path.startsWith("/api/tasks")
    || request.path.startsWith("/api/sops")
    || request.path.startsWith("/api/insight-events")
    // `/api/events…` is the alias prefix for `/api/insight-events…`: routes/insight-events.ts
    // registers the same handlers twice (`/api/insight-events/:id/status` and
    // `/api/events/:id/acknowledge|ignore|convert-to-task`, plus list/detail). Both
    // prefixes must reach the same capability branch — otherwise the alias falls
    // into the admin|operator default and manager / ads_operator / product_researcher
    // get a 403 on a route whose canonical twin they are allowed to call.
    || request.path.startsWith("/api/events")
  ) {
    return registered(capabilityPolicy("manage_workflow"), "branch:workflow");
  }

  return matchExplicitRule(request) ?? unregistered();
}

function policyAllowsRole(role: UserRole, policy: BusinessPolicy): boolean {
  switch (policy.kind) {
    case "capability":
      return hasBusinessCapability(role, policy.capability);
    case "roles":
      return policy.roles.includes(role);
    case "authenticated":
    case "public":
      return true;
  }
}

/**
 * Fail-closed: an unregistered business write is denied for every role (including admin)
 * and logged once per method+path so a forgotten registration surfaces immediately in the
 * logs and in `business-request-authorization.test.ts` instead of silently widening access.
 */
function warnUnregisteredBusinessRequest(request: BusinessRequest): void {
  const key = `${request.method} ${request.path}`;
  if (warnedUnregisteredRequests.has(key)) return;
  if (warnedUnregisteredRequests.size >= UNREGISTERED_WARN_LIMIT) {
    warnedUnregisteredRequests.clear();
  }
  warnedUnregisteredRequests.add(key);
  console.warn(
    `[authz] Denied an unregistered business write: ${key}. `
    + "Add an explicit policy to business-request-authorization.ts (the admin|operator default was removed)."
  );
}

export function canModifyBusinessRequest(role: UserRole, request: BusinessRequest): boolean {
  const resolution = resolveBusinessAuthorization(request);
  if (!resolution.registered || !resolution.policy) {
    warnUnregisteredBusinessRequest(request);
    return false;
  }
  return policyAllowsRole(role, resolution.policy);
}
