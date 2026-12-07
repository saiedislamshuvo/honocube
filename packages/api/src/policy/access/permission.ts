import { ApiError } from "../../utils/errors.js";
import { getUserRoles } from "../roles.js";

/**
 * Evaluates resource-level access for an operation. Sequence is role-based
 * access, declarative permission strings (via auth.can), then custom row-level
 * authorize callbacks. Every enabled operation shares this one enforcement.
 */
export async function checkAccess(
  globalConfig: any,
  config: any,
  appContext: any,
  action:
    | "list"
    | "detail"
    | "create"
    | "update"
    | "delete"
    | "batch-update"
    | "batch-delete"
    | "import-preview"
    | "import-execute"
    | "import-template"
    | "aggregate",
  record?: any
): Promise<void> {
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
  if (requiredPermission && globalConfig?.auth?.can) {
    const hasPermission = await globalConfig.auth.can(appContext, requiredPermission, record);
    if (!hasPermission) throw ApiError.forbidden();
  } else if (requiredPermission && !globalConfig?.auth?.can) {
    throw ApiError.internal(`Resource requires permission '${requiredPermission}' but 'auth.can' is not configured in createApp.`);
  }

  // 2. Check custom authorize callback (Row-Level Security)
  if (config.authorize) {
    const isAuthorized = await config.authorize(appContext, action, record);
    if (!isAuthorized) throw ApiError.forbidden();
  }
}
