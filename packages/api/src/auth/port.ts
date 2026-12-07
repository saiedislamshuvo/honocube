import type { Context } from "hono";

/**
 * The actor the framework knows about: identity, roles, tenant membership.
 * Identity is the answer to "who is calling?", independent of what the actor
 * is allowed to do (that's `policy/`).
 */
export interface Actor {
  id: string | number;
  roles?: string[];
  tenantId?: string | number | null;
  [key: string]: unknown;
}

/**
 * AuthPort — third-party authentication adapters implement this shape.
 * The runtime `can` callback accepts contextual request parameters
 * (`appContext`, permission, optional record) so row-aware decisions are
 * possible. Auth also supplies `getRole` for declarative role policies.
 */
export interface AuthPort {
  /** Resolve the caller from the request context. */
  resolve?(c: Context<{ Bindings: any }> | any): Promise<Actor | null> | Actor | null;
  /** Check a permission string against the calling actor's context. */
  can?(appContext: Actor | any, permission: string, record?: unknown): boolean | Promise<boolean>;
  /** Role hook used by `policy/` (RBAC, transitions, row scope). */
  getRole?(appContext: Actor | any): string | string[] | null | undefined | Promise<string | string[] | null | undefined>;
}
export type { AuthPort as ThirdPartyAuthPort };

/** Re-export the contracts port shape where aliases are useful. */
export type { AuthPort as BaseAuthPort } from "@honocube/contracts";
