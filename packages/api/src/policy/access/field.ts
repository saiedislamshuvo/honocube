import { ApiError } from "../../utils/errors.js";
import { getUserRoles } from "../roles.js";

/**
 * Evaluates a field-level field rule against the appContext/record. Rules may
 * be literal booleans, role/permission strings, role arrays, or a function
 * returning a boolean. `rule.write`/`rule.read` is decided by auth (can), role
 * membership, or the custom predicate in that order.
 */
export async function evaluateFieldRule(
  rule: boolean | string | string[] | ((appContext: any, record?: any) => boolean | Promise<boolean>),
  globalConfig: any,
  appContext: any,
  record?: any
): Promise<boolean> {
  if (typeof rule === "boolean") {
    return rule;
  }
  if (typeof rule === "function") {
    return await rule(appContext, record);
  }
  if (Array.isArray(rule)) {
    const userRoles = await getUserRoles(globalConfig, appContext);
    return userRoles.some((r) => rule.includes(r));
  }
  if (typeof rule === "string") {
    if (globalConfig?.auth?.can) {
      return await globalConfig.auth.can(appContext, rule, record);
    }
    const userRoles = await getUserRoles(globalConfig, appContext);
    return userRoles.includes(rule);
  }
  return true;
}

/**
 * Sanitizes a write payload by stripping or rejecting fields a field-level
 * write rule denies. Runs before validation on every write path, so field
 * protection cannot be bypassed via batch, nested, or import routes.
 */
export async function sanitizeWritePayload(
  config: any,
  globalConfig: any,
  data: any,
  appContext: any,
  existingRecord?: any
): Promise<any> {
  if (!config.fields || typeof data !== "object" || data === null) return data;

  const strategy = config.fieldViolationStrategy ?? "strip";

  for (const [fieldName, rule] of Object.entries(config.fields as Record<string, any>)) {
    if (rule.write !== undefined && fieldName in data) {
      const isAllowed = await evaluateFieldRule(rule.write, globalConfig, appContext, existingRecord);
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
}

/**
 * Fields the caller may not read: `config.hidden` plus fields whose FLAC
 * read rule denies this caller. Query surfaces (list filter/sort/search,
 * aggregate filter/groupBy/metrics) must refuse these fields — otherwise a
 * hidden field can be probed value-by-value through filter counts even
 * though it never appears in a response body.
 */
export async function deniedReadFields(
  config: any,
  globalConfig: any,
  appContext: any
): Promise<Set<string>> {
  const denied = new Set<string>((config.hidden as string[] | undefined) ?? []);
  for (const [fieldName, rule] of Object.entries((config.fields ?? {}) as Record<string, any>)) {
    if (rule?.read !== undefined && !(await evaluateFieldRule(rule.read, globalConfig, appContext))) {
      denied.add(fieldName);
    }
  }
  return denied;
}
