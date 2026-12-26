import type { Actor } from "./auth-port.js";
import { ApiError } from "../utils/errors.js";

/** Principal-independent permission inputs shared by `contracts/` and policy. */
export interface PermissionInput {
  /** The verified caller, if the adapter supplies one. */
  actor?: Actor | null;
  /** Declarative action/permission string (e.g. products.update, docs.approve). */
  action: string;
  /** The resource name, record instance, or target object. */
  resource: unknown;
  /** App context the policy evaluated for this request. */
  appContext?: unknown;
}

/**
 * Record-independent `auth.can` memo, keyed by (auth identity,
 * appContext identity, permission). The appContext is the request-start
 * capability snapshot, so this is request-scoped in practice: repeated
 * record-independent checks (access, cache fingerprint, denied-field
 * derivation) pay one `can` per permission per request. Calls WITH a
 * record are never memoised — the answer may depend on the row.
 * Rejections are evicted, never cached.
 */
const canMemos = new WeakMap<object, WeakMap<object, Map<string, Promise<boolean>>>>();

const isObjectLike = (v: any): v is object =>
  v !== null && (typeof v === "object" || typeof v === "function");

export async function canMemoised(
  auth: any,
  appContext: any,
  permission: string,
  record?: any
): Promise<boolean> {
  if (record !== undefined || !isObjectLike(auth) || !isObjectLike(appContext)) {
    return !!await auth.can(appContext, permission, record);
  }
  let byContext = canMemos.get(auth);
  if (!byContext) {
    byContext = new WeakMap();
    canMemos.set(auth, byContext);
  }
  let byPermission = byContext.get(appContext);
  if (!byPermission) {
    byPermission = new Map();
    byContext.set(appContext, byPermission);
  }
  let memo = byPermission.get(permission);
  if (!memo) {
    memo = (async () => !!await (auth as any).can(appContext, permission, undefined))();
    byPermission.set(permission, memo);
    memo.catch(() => {
      if (byPermission!.get(permission) === memo) byPermission!.delete(permission);
    });
  }
  return memo;
}

/**
 * Normalizes the contracts.AuthPort.can(actor, action, resource) shape to the
 * runtime AppConfig.auth.can(appContext, permission, record) form. App-level
 * adapters keep receiving the appContext they already know; only the call
 * inputs have a canonical shape in `policy/auth-*.ts`, not a duplicate permission system.
 */
export async function authorizePermission(
  auth: any,
  input: PermissionInput,
): Promise<boolean> {
  if (!auth?.can) {
    throw ApiError.internal(
      `Permission '${input.action}' requires an auth.can permission engine, but it is not configured in createApp.`,
    );
  }

  const actor = input.actor ?? null;
  const appContext = input.appContext ?? actor;
  return canMemoised(auth, appContext, input.action, input.resource);
}

/** Convenience composition for resource and workflow permission rules. */
export function createPermissionChecker(globalConfig: any) {
  return (appContext: unknown, action: string, resource: unknown) =>
    authorizePermission(globalConfig?.auth, {
      action,
      resource,
      appContext,
    });
}

/** Exposes the contracts-compatible call shape to third-party auth adapters. */
export function toContractsPermissionInput(input: PermissionInput): {
  actor: Actor | null;
  action: string;
  resource: unknown;
} {
  return { actor: input.actor ?? null, action: input.action, resource: input.resource };
}
