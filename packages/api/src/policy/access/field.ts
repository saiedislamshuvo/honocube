import { ApiError } from "../../utils/errors.js";
import { getUserRoles } from "../roles.js";

export type FieldRuleValue =
  | boolean
  | string
  | string[]
  | ((appContext: any, record?: any) => boolean | Promise<boolean>);

/** Whether a value is a recognized field-rule shape. */
export function isValidFieldRuleValue(rule: unknown): rule is FieldRuleValue {
  return (
    typeof rule === "boolean" ||
    typeof rule === "string" ||
    typeof rule === "function" ||
    (Array.isArray(rule) && rule.every((r) => typeof r === "string"))
  );
}

/**
 * Validates `config.fields` at resource definition time. An unrecognized
 * rule shape — `{ roles: [...] }`, a typo'd key like `reed`, a numeric
 * rule — throws here instead of silently disabling field-level access
 * control at request time (H13). Fail fast, fail loud.
 */
export function validateFieldRules(config: any): void {
  if (config?.hidden !== undefined) {
    if (!Array.isArray(config.hidden) || config.hidden.some((f: any) => typeof f !== "string")) {
      throw new Error(
        `Resource '${config.name}': 'hidden' must be an array of field names.`
      );
    }
  }
  if (config?.fields === undefined) return;
  if (typeof config.fields !== "object" || config.fields === null || Array.isArray(config.fields)) {
    throw new Error(
      `Resource '${config.name}': 'fields' must be an object mapping field names to field rules.`
    );
  }
  for (const [fieldName, rule] of Object.entries(config.fields as Record<string, any>)) {
    if (typeof rule !== "object" || rule === null || Array.isArray(rule)) {
      throw new Error(
        `Resource '${config.name}': field rule for '${fieldName}' must be an object like { read: ["admin"], write: false }.`
      );
    }
    for (const key of Object.keys(rule)) {
      if (key !== "read" && key !== "write" && key !== "mask") {
        throw new Error(
          `Resource '${config.name}': unknown key '${key}' in field rule for '${fieldName}'. Valid keys: read, write, mask.`
        );
      }
    }
    for (const direction of ["read", "write"] as const) {
      if (rule[direction] !== undefined && !isValidFieldRuleValue(rule[direction])) {
        throw new Error(
          `Resource '${config.name}': field rule '${fieldName}.${direction}' has an unrecognized shape. ` +
            `Use a boolean, a role/permission string, an array of role strings, or a function.`
        );
      }
    }
    if (rule.mask !== undefined && typeof rule.mask !== "string" && typeof rule.mask !== "function") {
      throw new Error(
        `Resource '${config.name}': field rule '${fieldName}.mask' must be a string or a function.`
      );
    }
  }
}

/**
 * Evaluates a field-level field rule against the appContext/record. Rules may
 * be literal booleans, role/permission strings, role arrays, or a function
 * returning a boolean. `rule.write`/`rule.read` is decided by auth (can), role
 * membership, or the custom predicate in that order.
 *
 * Fail-closed (H13): an unrecognized rule shape denies, and a predicate or
 * permission check that throws denies. Startup validation
 * (`validateFieldRules`) should catch bad shapes first; this is the
 * defence-in-depth for rules constructed dynamically.
 */
export async function evaluateFieldRule(
  rule: boolean | string | string[] | ((appContext: any, record?: any) => boolean | Promise<boolean>),
  globalConfig: any,
  appContext: any,
  record?: any
): Promise<boolean> {
  try {
    if (typeof rule === "boolean") {
      return rule;
    }
    if (typeof rule === "function") {
      return Boolean(await rule(appContext, record));
    }
    if (Array.isArray(rule)) {
      if (!rule.every((r) => typeof r === "string")) return false;
      const userRoles = await getUserRoles(globalConfig, appContext);
      return userRoles.some((r) => rule.includes(r));
    }
    if (typeof rule === "string") {
      if (globalConfig?.auth?.can) {
        return Boolean(await globalConfig.auth.can(appContext, rule, record));
      }
      const userRoles = await getUserRoles(globalConfig, appContext);
      return userRoles.includes(rule);
    }
  } catch {
    return false;
  }
  return false;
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
