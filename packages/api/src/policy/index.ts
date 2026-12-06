import { ApiError } from "../utils/errors.js";

/**
 * Builds the policy enforcer for a resource. The returned functions capture
 * the app/resource config so every operation path — single, batch, nested,
 * toggle — enforces the same roles, permissions, field rules and workflow
 * state. This is the security surface: extracting it keeps the invariants
 * in one reviewable place.
 */
export function createPolicyEnforcer(globalConfig: any, config: any) {
  const getUserRoles = async (appContext: any): Promise<string[]> => {
    if (globalConfig?.auth?.getRole) {
      const customRole = await globalConfig.auth.getRole(appContext);
      if (customRole == null) return [];
      return Array.isArray(customRole) ? customRole.map(String) : [String(customRole)];
    }

    const roles = new Set<string>();
    const candidates = [
      appContext?.role,
      appContext?.roles,
      appContext?.user?.role,
      appContext?.user?.roles,
      appContext?.member?.role,
      appContext?.member?.roles,
      appContext?.session?.user?.role,
      appContext?.session?.user?.roles,
      appContext?.session?.member?.role,
      appContext?.session?.member?.roles,
    ];

    for (const val of candidates) {
      if (val != null) {
        if (Array.isArray(val)) {
          for (const item of val) {
            if (item != null) roles.add(String(item));
          }
        } else {
          roles.add(String(val));
        }
      }
    }

    return Array.from(roles);
  };

  const evaluateFieldRule = async (
    rule: boolean | string | string[] | ((appContext: any, record?: any) => boolean | Promise<boolean>),
    appContext: any,
    record?: any
  ): Promise<boolean> => {
    if (typeof rule === "boolean") {
      return rule;
    }
    if (typeof rule === "function") {
      return await rule(appContext, record);
    }
    if (Array.isArray(rule)) {
      const userRoles = await getUserRoles(appContext);
      return userRoles.some((r) => rule.includes(r));
    }
    if (typeof rule === "string") {
      if (globalConfig?.auth?.can) {
        return await globalConfig.auth.can(appContext, rule, record);
      }
      const userRoles = await getUserRoles(appContext);
      return userRoles.includes(rule);
    }
    return true;
  };

  const sanitizeWritePayload = async (
    data: any,
    appContext: any,
    existingRecord?: any
  ) => {
    if (!config.fields || typeof data !== "object" || data === null) return data;

    const strategy = config.fieldViolationStrategy ?? "strip";

    for (const [fieldName, rule] of Object.entries(config.fields as Record<string, any>)) {
      if (rule.write !== undefined && fieldName in data) {
        const isAllowed = await evaluateFieldRule(rule.write, appContext, existingRecord);
        if (!isAllowed) {
          if (strategy === "reject") {
            throw new ApiError(
              403,
              "FIELD_FORBIDDEN",
              `Not authorized to modify field '${fieldName}' on '${config.name}'.`
            );
          } else {
            delete data[fieldName];
          }
        }
      }
    }
    return data;
  };

  const checkAccess = async (
    appContext: any,
    action: "list" | "detail" | "create" | "update" | "delete" | "batch-update" | "batch-delete" | "import-preview" | "import-execute" | "import-template" | "aggregate",
    record?: any
  ) => {
    // 0. Check declarative roles (RBAC)
    if (config.roles) {
      let allowedRoles: string[] | undefined = undefined;
      if (Array.isArray(config.roles)) {
        allowedRoles = config.roles;
      } else if (typeof config.roles === "object") {
        allowedRoles = (config.roles as any)[action];
      }

      if (allowedRoles) {
        const userRoles = await getUserRoles(appContext);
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
  };

  /**
   * Enforces the resource's workflow state rules for a mutation touching one
   * record. Single-row mutations already enforce this inline; batch and toggle
   * routes call this helper so every write path shares the same policy.
   *
   * `fields` lists the field names the mutation writes. Omitting it represents
   * a delete, which is only allowed while the document is in an editable state.
   * Returns the fields a "strip" strategy removed, so a shared batch payload can
   * avoid writing fields a locked record does not permit.
   */
  const enforceWorkflowMutation = async (
    record: any,
    appContext: any,
    fields?: string[]
  ): Promise<Set<string>> => {
    const stripped = new Set<string>();
    if (!config.workflow) return stripped;

    const statusField = config.workflow.field ?? "status";
    const initialStatus = config.workflow.initial ?? "draft";
    const currentState = record[statusField] ?? initialStatus;
    const stateConfig = config.workflow.states?.[currentState];
    const defaultEditableStates = config.workflow.editableStates ?? [initialStatus];
    const isStateFullyEditable = stateConfig
      ? stateConfig.editable === true
      : defaultEditableStates.includes(currentState);

    if (stateConfig?.roles) {
      const userRoles = await getUserRoles(appContext);
      const hasRole = userRoles.some((r) => stateConfig.roles!.includes(r));
      if (!hasRole) {
        throw new ApiError(
          403,
          "WORKFLOW_FORBIDDEN",
          `Not authorized to modify documents in state '${currentState}'.`
        );
      }
    }

    if (isStateFullyEditable) return stripped;

    if (fields === undefined) {
      throw new ApiError(
        403,
        "WORKFLOW_LOCKED",
        `Document in state '${currentState}' is locked and cannot be deleted.`
      );
    }

    const allowedFields = stateConfig?.allowFields ?? [];
    if (allowedFields.length === 0) {
      throw new ApiError(
        403,
        "WORKFLOW_LOCKED",
        `Document in state '${currentState}' is locked and cannot be modified.`
      );
    }

    for (const field of fields) {
      if (field === statusField) continue;
      if (!allowedFields.includes(field)) {
        if (config.fieldViolationStrategy === "reject") {
          throw new ApiError(
            403,
            "FIELD_FORBIDDEN",
            `Field '${field}' cannot be modified while document is in state '${currentState}'.`
          );
        }
        stripped.add(field);
      }
    }
    return stripped;
  };

  return { getUserRoles, evaluateFieldRule, sanitizeWritePayload, checkAccess, enforceWorkflowMutation };
}
