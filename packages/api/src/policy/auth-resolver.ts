import type { Actor } from "./auth-port.js";

/**
 * Resolves who is calling through the configured auth port, or by inspecting
 * the existing request's appContext. Returns an actor with id/roles/tenantId.
 *
 * Resolution order (unchanged behavior):
 * 1. explicit `audit.getActorId` when configured
 * 2. auth port's `resolve(c)`
 * 3. heuristic appContext fields (userId, user.id, actorId, sub)
 */
export async function resolveActor(c: any, auth?: any, appContext?: any): Promise<string | number | null> {
  if (auth?.resolve) {
    const a = await auth.resolve(c);
    if (a && a.id !== undefined && a.id !== null) return a.id;
  }
  if (appContext && typeof appContext === "object") {
    return (
      appContext.userId ??
      appContext.user?.id ??
      appContext.actorId ??
      appContext.sub ??
      null
    );
  }
  return null;
}

/**
 * Normalizes an appContext to the actor shape used across the framework.
 * The supplied auth port's resolve takes precedence over a bare appContext.
 */
export async function resolveActorObject(c: any, auth?: any, appContext?: any): Promise<Actor | null> {
  if (auth?.resolve) {
    const actor = await auth.resolve(c);
    return actor ?? null;
  }
  if (appContext && typeof appContext === "object") {
    const id = (appContext.userId ?? appContext.user?.id ?? appContext.actorId ?? appContext.sub) as string | number | undefined;
    if (id !== undefined && id !== null) {
      return { id, roles: appContext.roles, tenantId: appContext.tenantId };
    }
  }
  return null;
}
