import type { Actor } from "./port.js";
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
 * Normalizes the contracts.AuthPort.can(actor, action, resource) shape to the
 * runtime AppConfig.auth.can(appContext, permission, record) form. App-level
 * adapters keep receiving the appContext they already know; only the call
 * inputs have a canonical shape in `auth/`, not a duplicate permission system.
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
  return !!await auth.can(appContext, input.action, input.resource);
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
