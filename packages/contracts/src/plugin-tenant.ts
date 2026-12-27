/**
 * Shared tenant isolation for plugin admin routes and plugin stores (C4).
 *
 * The rule, stated once so no plugin can drift from it:
 *
 * - Tenant scope comes from resolved request context only — never from a
 *   query parameter or request body.
 * - Every store operation takes an explicit {@link PluginTenantScope}.
 *   There is no implicit "all tenants" / "global object" fallback: an
 *   unresolved tenant is a 403, and a by-id object owned by another
 *   tenant is a 404 (its existence is not confirmed to the caller).
 * - Reusing an id that already exists under another tenant is a 409
 *   ({@link PluginTenantConflictError}), never an overwrite/upsert.
 * - Single-tenant deployments opt out explicitly with
 *   `tenancy: { mode: "single" }` in the plugin factory options. That
 *   maps every request to one fixed bucket ({@link SINGLE_TENANT_ID} by
 *   default, or `singleTenantId`) and also matches legacy rows written
 *   before tenant stamping existed (`tenantId` null/undefined). It is
 *   the only mode in which legacy global rows are visible; in the
 *   default multi-tenant mode they are orphaned (invisible, never
 *   delivered to, never clearable by a tenant) until an operator
 *   re-stamps or deletes them through a system-scope store call.
 * - {@link SYSTEM_TENANT_SCOPE} is the explicit operator/trusted-code
 *   scope used by dispatch loops that must enumerate rules/endpoints
 *   across tenants before matching an event's tenant by equality. It
 *   can only be constructed by server-side code — plugin routes build
 *   their scope with {@link requireTenant}, which never returns it.
 *
 * Zero dependencies, like the rest of contracts.
 */

import type { PluginRequestContext } from "./plugin.js";

/** Reserved bucket id for explicit single-tenant mode. */
export const SINGLE_TENANT_ID = "__single__";

/** How a plugin resolves tenant scope for its admin routes. */
export interface PluginTenancyOptions {
  /**
   * `"multi"` (default): a tenant must resolve from request context or
   * the route answers 403. `"single"`: explicit opt-out for
   * single-tenant deployments — every request maps to one bucket.
   */
  mode?: "multi" | "single";
  /** Bucket id used in single mode. Default {@link SINGLE_TENANT_ID}. */
  singleTenantId?: string;
}

/**
 * The tenant scope every plugin store operation takes. Construct it with
 * {@link requireTenant} (routes), {@link tenantScope} /
 * {@link singleTenantScope} (trusted code), or use
 * {@link SYSTEM_TENANT_SCOPE} for operator/dispatch enumeration.
 */
export interface PluginTenantScope {
  tenantId: string;
  mode: "multi" | "single" | "system";
  /**
   * Also match legacy rows with no tenant stamp. True only in explicit
   * single-tenant mode (and for the system scope, which matches all).
   */
  includeLegacyGlobal: boolean;
}

/**
 * Explicit all-tenants scope for trusted in-process code (dispatch
 * enumeration, operator maintenance, tests). Plugin routes must never
 * use it: {@link requireTenant} cannot produce it.
 */
export const SYSTEM_TENANT_SCOPE: PluginTenantScope = Object.freeze({
  tenantId: "__system__",
  mode: "system",
  includeLegacyGlobal: true,
});

/** Strict multi-tenant scope for one tenant id. */
export function tenantScope(tenantId: string | number): PluginTenantScope {
  return { tenantId: String(tenantId), mode: "multi", includeLegacyGlobal: false };
}

/** The fixed bucket scope for explicit single-tenant mode. */
export function singleTenantScope(
  options?: PluginTenancyOptions
): PluginTenantScope {
  const tenantId = options?.singleTenantId?.trim() || SINGLE_TENANT_ID;
  return { tenantId, mode: "single", includeLegacyGlobal: true };
}

/**
 * Normalizes a scope-or-tenant-id argument (filters historically took a
 * bare `tenantId` string). `undefined` stays `undefined` — callers must
 * treat a missing scope as "matches nothing", never as "all tenants",
 * unless they explicitly substitute {@link SYSTEM_TENANT_SCOPE}.
 */
export function normalizeTenantScope(
  scope: PluginTenantScope | string | number | null | undefined
): PluginTenantScope | undefined {
  if (scope === null || scope === undefined || scope === "") return undefined;
  if (typeof scope === "object") return scope;
  return tenantScope(scope);
}

/**
 * Does an object stamped with `objectTenantId` belong to `scope`?
 * Strict string equality; a missing scope matches nothing; a legacy
 * unstamped object matches only single/system scopes.
 */
export function tenantScopeMatches(
  scope: PluginTenantScope | string | number | null | undefined,
  objectTenantId: string | number | null | undefined
): boolean {
  const normalized = normalizeTenantScope(scope);
  if (!normalized) return false;
  if (normalized.mode === "system") return true;
  if (objectTenantId === null || objectTenantId === undefined || objectTenantId === "") {
    return normalized.includeLegacyGlobal;
  }
  return String(objectTenantId) === normalized.tenantId;
}

/**
 * Event/rule tenant equality (H7): a rule or endpoint fires only when
 * its tenant equals the event's tenant. Both unstamped (standalone
 * single-tenant engine use) matches; exactly one unstamped never does,
 * so a global rule cannot receive another tenant's events and a tenant
 * rule cannot fire on tenant-less events.
 */
export function tenantIdsEqual(
  a: string | number | null | undefined,
  b: string | number | null | undefined
): boolean {
  const left = a === null || a === undefined || a === "" ? null : String(a);
  const right = b === null || b === undefined || b === "" ? null : String(b);
  return left === right;
}

/**
 * Cross-tenant id reuse (or an attempt to move an object to another
 * tenant). Plugin routes map this to 409; stores throw it instead of
 * overwriting another tenant's object.
 */
export class PluginTenantConflictError extends Error {
  readonly status = 409;
  readonly code = "TENANT_ID_CONFLICT";
  constructor(message = "An object with this id already exists under another tenant.") {
    super(message);
    this.name = "PluginTenantConflictError";
  }
}

export function isPluginTenantConflictError(
  error: unknown
): error is PluginTenantConflictError {
  return (
    error instanceof PluginTenantConflictError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "TENANT_ID_CONFLICT")
  );
}

/**
 * Throws {@link PluginTenantConflictError} when `existingTenantId` is
 * stamped and does not belong to `scope` — i.e. a create/register/upsert
 * is trying to reuse another tenant's id. Same-tenant and legacy
 * unstamped objects do not throw here; create routes separately reject
 * same-tenant duplicates with 409.
 */
export function assertNoCrossTenantId(
  existingTenantId: string | number | null | undefined,
  scope: PluginTenantScope
): void {
  if (
    existingTenantId !== null &&
    existingTenantId !== undefined &&
    existingTenantId !== "" &&
    !tenantScopeMatches(scope, existingTenantId)
  ) {
    throw new PluginTenantConflictError();
  }
}

/**
 * Create/register/upsert guard shared by plugin stores (C4): the new
 * object's tenant must belong to the caller's scope (when given), and
 * an existing object with the same id must belong to that scope too —
 * cross-tenant (or, in multi mode, legacy unstamped) id reuse throws
 * {@link PluginTenantConflictError} instead of overwriting. Without a
 * scope (trusted operator seeding) only a stamped different tenant
 * conflicts, so re-seeding the same endpoint/rule stays idempotent.
 */
export function assertTenantCreateAllowed(
  existingTenantId: string | number | null | undefined,
  hasExisting: boolean,
  objectTenantId: string | number | null | undefined,
  scope?: PluginTenantScope
): void {
  if (scope && scope.mode !== "system") {
    if (
      objectTenantId !== null &&
      objectTenantId !== undefined &&
      objectTenantId !== "" &&
      !tenantScopeMatches(scope, objectTenantId)
    ) {
      throw new PluginTenantConflictError(
        "Object tenant does not match the caller's tenant scope."
      );
    }
    if (hasExisting && !tenantScopeMatches(scope, existingTenantId)) {
      throw new PluginTenantConflictError();
    }
    return;
  }
  if (
    hasExisting &&
    existingTenantId !== null &&
    existingTenantId !== undefined &&
    existingTenantId !== "" &&
    !tenantIdsEqual(existingTenantId, objectTenantId)
  ) {
    throw new PluginTenantConflictError();
  }
}

/**
 * Tenant is immutable: an update may repeat the object's tenant (or omit
 * it) but never move the object to another tenant. Throws
 * {@link PluginTenantConflictError} on a move attempt. Plugin routes
 * strip `tenantId` from bodies before this is ever reached; this is the
 * store/engine-level backstop against rule/object theft.
 */
export function assertTenantImmutable(
  existingTenantId: string | number | null | undefined,
  patchTenantId: string | number | null | undefined
): void {
  if (patchTenantId === undefined) return;
  if (!tenantIdsEqual(existingTenantId, patchTenantId)) {
    throw new PluginTenantConflictError(
      "tenantId is immutable; an object cannot be moved to another tenant."
    );
  }
}

function tenantCandidate(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    // Multi-membership is ambiguous for a plugin admin route: the caller
    // must act as one tenant. Exactly one membership resolves; zero or
    // several do not (403 in multi mode, never "all of them").
    return value.length === 1 ? tenantCandidate(value[0]) : undefined;
  }
  if (typeof value === "string") return value.trim() ? value : undefined;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

/**
 * Resolves the caller's tenant id from request context only — the one
 * replacement for the copy-pasted `resolvedTenantId` helpers. Checks, in
 * order: `c.get("tenantId")`, `appContext.tenantId`,
 * `appContext.tenantIds` (single membership only), `appContext.tenant.id`,
 * `appContext.user.tenantId`, `appContext.user.tenantIds`,
 * `appContext.actor.tenantId`. Query/body are never consulted.
 */
export function resolvePluginTenantId(
  c: PluginRequestContext<any> | any
): string | undefined {
  const appContext = (c?.get?.("appContext") ?? {}) as Record<string, any>;
  const candidates: unknown[] = [
    c?.get?.("tenantId"),
    appContext.tenantId,
    appContext.tenantIds,
    appContext.tenant?.id,
    appContext.user?.tenantId,
    appContext.user?.tenantIds,
    appContext.actor?.tenantId,
  ];
  for (const candidate of candidates) {
    const resolved = tenantCandidate(candidate);
    if (resolved !== undefined) return resolved;
  }
  return undefined;
}

/**
 * Resolves the caller's user id from request context only — the
 * per-user counterpart of {@link resolvePluginTenantId}, for plugin
 * surfaces owned by one user (the notification inbox). Checks, in
 * order: `c.get("userId")`, `appContext.userId`, `appContext.user.id`,
 * `appContext.actor.id`, `appContext.actorId`. Query/body are never
 * consulted, so a caller cannot name another user's inbox.
 */
export function resolvePluginUserId(
  c: PluginRequestContext<any> | any
): string | undefined {
  const appContext = (c?.get?.("appContext") ?? {}) as Record<string, any>;
  const candidates: unknown[] = [
    c?.get?.("userId"),
    appContext.userId,
    appContext.user?.id,
    appContext.actor?.id,
    appContext.actorId,
  ];
  for (const candidate of candidates) {
    const resolved = tenantCandidate(candidate);
    if (resolved !== undefined) return resolved;
  }
  return undefined;
}

export type RequireTenantResult =
  | { ok: true; scope: PluginTenantScope; tenantId: string }
  | { ok: false; response: Response };

/**
 * The route-level gate every tenant-scoped plugin handler runs first.
 * Multi mode: unresolved tenant (or the reserved single-tenant bucket
 * id presented as a real tenant) answers 403 `TENANT_REQUIRED` — never
 * an all-tenants/global fallback. Single mode: always the fixed bucket.
 */
export function requireTenant(
  c: PluginRequestContext<any> | any,
  options?: PluginTenancyOptions
): RequireTenantResult {
  if (options?.mode === "single") {
    const scope = singleTenantScope(options);
    return { ok: true, scope, tenantId: scope.tenantId };
  }
  const tenantId = resolvePluginTenantId(c);
  if (tenantId === undefined || tenantId === SINGLE_TENANT_ID) {
    return {
      ok: false,
      response: c.json(
        {
          error:
            "tenant must be resolved from request context; plugin routes never fall back to all tenants. " +
            'Single-tenant deployments must opt in with tenancy: { mode: "single" }.',
          code: "TENANT_REQUIRED",
        },
        403
      ),
    };
  }
  const scope = tenantScope(tenantId);
  return { ok: true, scope, tenantId };
}

/**
 * Scope for an event/record tenant under a plugin's tenancy options, for
 * dispatch paths: single mode maps an unstamped event to the bucket;
 * multi mode requires a stamped tenant (unstamped returns `undefined`,
 * meaning "deliver to no tenant endpoint/rule").
 */
export function scopeForEventTenant(
  eventTenantId: string | number | null | undefined,
  options?: PluginTenancyOptions
): PluginTenantScope | undefined {
  if (options?.mode === "single") return singleTenantScope(options);
  const tenantId = tenantCandidate(eventTenantId);
  return tenantId === undefined ? undefined : tenantScope(tenantId);
}

/**
 * Builds a SQL tenant predicate for Drizzle stores without contracts
 * depending on drizzle-orm: the caller passes its `eq`/`or`/`isNull`.
 * Returns `undefined` for the system scope (no predicate = all rows,
 * explicit operator scope only). Single mode also matches legacy
 * unstamped rows (`tenant_id IS NULL`).
 */
export function tenantScopeCondition<Column, Condition>(
  scope: PluginTenantScope,
  column: Column,
  ops: {
    eq: (column: Column, value: string) => Condition;
    or: (...conditions: Condition[]) => Condition;
    isNull: (column: Column) => Condition;
  }
): Condition | undefined {
  if (scope.mode === "system") return undefined;
  const own = ops.eq(column, scope.tenantId);
  // Legacy unstamped rows are NULL or '' (the empty-string sentinel
  // tables with a NOT NULL tenant column use so a unique index can
  // cover unstamped rows); tenantScopeMatches treats both as legacy,
  // so the SQL predicate must too.
  return scope.includeLegacyGlobal
    ? ops.or(own, ops.isNull(column), ops.eq(column, ""))
    : own;
}
