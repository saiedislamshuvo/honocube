import { ApiError } from "../../utils/errors.js";
import { parseDecimal } from "@honocube/contracts";
import { getUserRoles } from "../roles.js";
import { canMemoised } from "../../policy/auth-permission.js";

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
 * Whether a field rule's answer cannot depend on the record: booleans,
 * role arrays, and role strings when no `auth.can` engine is configured
 * (a string WITH `auth.can` receives the record, and function rules
 * always do). Record-independent rules are evaluated once per
 * projection/write batch instead of once per row.
 */
export function isRecordIndependentFieldRule(rule: unknown, globalConfig: any): boolean {
  if (typeof rule === "boolean") return true;
  if (Array.isArray(rule)) return rule.every((r) => typeof r === "string");
  if (typeof rule === "string") return !globalConfig?.auth?.can;
  return false;
}

/**
 * Validates `config.fields` at resource definition time. An unrecognized
 * rule shape — `{ roles: [...] }`, a typo'd key like `reed`, a numeric
 * rule — throws here instead of silently disabling field-level access
 * control at request time (H13). Fail fast, fail loud.
 */
export function validateFieldRules(config: any): void {
  for (const key of ["hidden", "writeOnly"] as const) {
    if (config?.[key] !== undefined) {
      if (!Array.isArray(config[key]) || config[key].some((f: any) => typeof f !== "string")) {
        throw new Error(
          `Resource '${config.name}': '${key}' must be an array of field names.`
        );
      }
    }
  }
  const overlap = ((config?.hidden as string[] | undefined) ?? []).filter((f) =>
    ((config?.writeOnly as string[] | undefined) ?? []).includes(f)
  );
  if (overlap.length > 0) {
    throw new Error(
      `Resource '${config.name}': field(s) ${overlap.join(", ")} are in both 'hidden' ` +
        `(server-only, client cannot write) and 'writeOnly' (client may write, never read). Pick one.`
    );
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
      if (!["read", "write", "mask", "type", "precision", "scale"].includes(key)) {
        throw new Error(
          `Resource '${config.name}': unknown key '${key}' in field rule for '${fieldName}'. Valid keys: read, write, mask, type, precision, scale.`
        );
      }
    }
    if (rule.type !== undefined && rule.type !== "decimal") {
      throw new Error(
        `Resource '${config.name}': field rule '${fieldName}.type' must be "decimal" when set, got ${JSON.stringify(rule.type)}.`
      );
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
        return await canMemoised(globalConfig.auth, appContext, rule, record);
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
  existingRecord?: any,
  /** Shared across one write batch: record-independent write decisions. */
  hoist?: Map<string, Promise<boolean>>
): Promise<any> {
  if (!config.fields || typeof data !== "object" || data === null) return data;

  const strategy = config.fieldViolationStrategy ?? "strip";

  for (const [fieldName, rule] of Object.entries(config.fields as Record<string, any>)) {
    // Decimal money fields: exact string-backed value, validated and
    // normalized on every write path (create/update/batch/import).
    if (rule.type === "decimal" && fieldName in data && data[fieldName] !== null && data[fieldName] !== undefined) {
      try {
        data[fieldName] = parseDecimal(data[fieldName], {
          precision: rule.precision, scale: rule.scale,
        });
      } catch (err: any) {
        throw new ApiError(400, "INVALID_DECIMAL",
          `Field '${fieldName}' on '${config.name}' must be an exact decimal string: ${err.message}`,
          { field: fieldName, value: data[fieldName] });
      }
    }
    // Decimal money fields: exact string-backed value, validated and
    // normalized on every write path (create/update/batch/import).
    if (rule.type === "decimal" && fieldName in data && data[fieldName] !== null && data[fieldName] !== undefined) {
      try {
        data[fieldName] = parseDecimal(data[fieldName], {
          precision: rule.precision, scale: rule.scale,
        });
      } catch (err: any) {
        throw new ApiError(400, "INVALID_DECIMAL",
          `Field '${fieldName}' on '${config.name}' must be an exact decimal string: ${err.message}`,
          { field: fieldName, value: data[fieldName] });
      }
    }
    if (rule.write !== undefined && fieldName in data) {
      let isAllowed: boolean;
      if (hoist && isRecordIndependentFieldRule(rule.write, globalConfig)) {
        let decision = hoist.get(fieldName);
        if (!decision) {
          decision = evaluateFieldRule(rule.write, globalConfig, appContext);
          hoist.set(fieldName, decision);
        }
        isAllowed = await decision;
      } else {
        isAllowed = await evaluateFieldRule(rule.write, globalConfig, appContext, existingRecord);
      }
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
const deniedMemos = new WeakMap<object, WeakMap<object, WeakMap<object, Promise<Set<string>>>>>();
const isObjectLike = (v: any): v is object =>
  v !== null && (typeof v === "object" || typeof v === "function");

async function resolveDeniedReadFields(
  config: any,
  globalConfig: any,
  appContext: any
): Promise<Set<string>> {
  const denied = new Set<string>([
    ...((config.hidden as string[] | undefined) ?? []),
    ...((config.writeOnly as string[] | undefined) ?? []),
  ]);
  for (const [fieldName, rule] of Object.entries((config.fields ?? {}) as Record<string, any>)) {
    if (rule?.read !== undefined && !(await evaluateFieldRule(rule.read, globalConfig, appContext))) {
      denied.add(fieldName);
    }
  }
  return denied;
}

export async function deniedReadFields(
  config: any,
  globalConfig: any,
  appContext: any
): Promise<Set<string>> {
  // Memoised per (config, globalConfig, appContext) identity: list,
  // cache-key derivation and projection share one evaluation per
  // request-start capability snapshot. Rejections are evicted.
  if (!isObjectLike(config) || !isObjectLike(globalConfig) || !isObjectLike(appContext)) {
    return resolveDeniedReadFields(config, globalConfig, appContext);
  }
  let byGlobal = deniedMemos.get(config);
  if (!byGlobal) { byGlobal = new WeakMap(); deniedMemos.set(config, byGlobal); }
  let byContext = byGlobal.get(globalConfig);
  if (!byContext) { byContext = new WeakMap(); byGlobal.set(globalConfig, byContext); }
  let memo = byContext.get(appContext);
  if (!memo) {
    memo = resolveDeniedReadFields(config, globalConfig, appContext);
    byContext.set(appContext, memo);
    memo.catch(() => { if (byContext!.get(appContext) === memo) byContext!.delete(appContext); });
  }
  return new Set(await memo);
}
