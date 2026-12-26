import type { ResourceMethodName } from "../../kernel/method-registry.js";
import { ApiError } from "../../utils/errors.js";
import { getUserRoles } from "../roles.js";
import { createPermissionChecker } from "../../policy/auth-permission.js";

/** Extra per-operation policy, used by custom actions. */
export interface AccessCheckOptions {
  /** Explicitly allow unauthenticated access to this operation. */
  public?: boolean;
  /** Roles allowed to run this operation (in addition to resource policy). */
  roles?: string[];
  /** Permission string required for this operation (via auth.can). */
  permission?: string;
  /**
   * Pre-load phase (H18): evaluate only the record-independent policy
   * (roles/permissions) before the row is loaded, so a denied caller gets
   * the same answer for existing and missing ids. The row-level
   * `authorize` callback runs after load; its failure answers 404.
   */
  skipRecordAuthorize?: boolean;
}

/**
 * Whether any policy covers `action` on this resource. A roles object or
 * permissions map that only names other actions does not cover this one.
 */
function hasPolicyFor(config: any, action: ResourceMethodName): boolean {
  if (config.public === true) return true;
  if (config.authorize) return true;
  if (config.permissions?.[action]) return true;
  if (Array.isArray(config.roles)) return true;
  if (config.roles && typeof config.roles === "object" && config.roles[action]) return true;
  return false;
}

/**
 * Throws when no policy covers `action` and the resource is not explicitly
 * public. Record-level handlers call this before loading the row so a
 * policy-less resource answers 403 for existing and non-existing ids alike
 * (no existence leak through 403-vs-404).
 */
export function assertAccessPolicyConfigured(config: any, action: ResourceMethodName): void {
  if (!hasPolicyFor(config, action)) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      `Resource '${config.name}' has no access policy for '${action}'. Configure roles, permissions, or authorize, or set public: true to allow unauthenticated access.`
    );
  }
}

/**
 * Evaluates resource-level access for an operation. Sequence is role-based
 * access, declarative permission strings (via auth.can), then custom row-level
 * authorize callbacks. Every enabled operation shares this one enforcement.
 *
 * Fail-closed: an operation with no covering policy (roles, permissions, or
 * authorize) is denied unless the resource explicitly sets `public: true`
 * (or a custom action sets its own `public: true`). "Not configured" never
 * means "public".
 */
export async function checkAccess(
  globalConfig: any,
  config: any,
  appContext: any,
  action: ResourceMethodName,
  record?: any,
  options?: AccessCheckOptions
): Promise<void> {
  const explicitlyPublic = options?.public === true;
  if (!explicitlyPublic) assertAccessPolicyConfigured(config, action);

  // Custom-action roles/permission apply even on an explicitly public action.
  if (options?.roles) {
    const userRoles = await getUserRoles(globalConfig, appContext);
    if (!userRoles.some((r) => options.roles!.includes(r))) {
      throw ApiError.forbidden();
    }
  }
  if (options?.permission) {
    const hasPermission = await createPermissionChecker(globalConfig)(appContext, options.permission, record);
    if (!hasPermission) throw ApiError.forbidden();
  }
  if (explicitlyPublic) return;

  // 0. Check declarative roles (RBAC)
  if (config.roles) {
    let allowedRoles: string[] | undefined = undefined;
    if (Array.isArray(config.roles)) {
      allowedRoles = config.roles;
    } else if (typeof config.roles === "object") {
      allowedRoles = (config.roles as any)[action];
    }

    if (allowedRoles) {
      const userRoles = await getUserRoles(globalConfig, appContext);
      const hasRole = userRoles.some((r) => allowedRoles!.includes(r));
      if (!hasRole) {
        throw new ApiError(
          403,
          "FORBIDDEN",
          `User role is not authorized to perform '${action}' on '${config.name}'.`
        );
      }
    }
  }
  // 1. Check declarative permission string
  const requiredPermission = config.permissions?.[action];
  if (requiredPermission) {
    const hasPermission = await createPermissionChecker(globalConfig)(appContext, requiredPermission, record);
    if (!hasPermission) throw ApiError.forbidden();
  }

  // 2. Check custom authorize callback (Row-Level Security)
  if (config.authorize && !options?.skipRecordAuthorize) {
    const isAuthorized = await config.authorize(appContext, action, record);
    if (!isAuthorized) throw ApiError.forbidden();
  }
}

type CheckAccessFn = (
  appContext: any,
  action: ResourceMethodName,
  record?: any,
  options?: AccessCheckOptions
) => Promise<void>;

/**
 * Record-independent authorization, run BEFORE loading the row (H18):
 * role/permission denial answers identically for existing and missing
 * ids, so record endpoints are not existence oracles. Also runs before
 * any OCC precondition check (C2).
 */
export async function checkAccessPreload(
  checkAccess: CheckAccessFn,
  appContext: any,
  action: ResourceMethodName
): Promise<void> {
  await checkAccess(appContext, action, undefined, { skipRecordAuthorize: true });
}

/**
 * Full authorization against the loaded row. A row-level authorize
 * failure answers 404 — indistinguishable from a missing or
 * out-of-scope record (H18).
 */
export async function checkRowAccess(
  checkAccess: CheckAccessFn,
  appContext: any,
  action: ResourceMethodName,
  record: any
): Promise<void> {
  try {
    await checkAccess(appContext, action, record);
  } catch (err) {
    if (err instanceof ApiError && err.status === 403) throw ApiError.notFound();
    throw err;
  }
}
