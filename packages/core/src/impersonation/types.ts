/**
 * Superadmin User & Tenant Impersonation (Issue #146).
 *
 * `ImpersonationUser` and `ImpersonationSession` are re-exported from
 * `@honocube/contracts` (RFC 0003 Phase 1.4 — one definition site). The helpers below
 * are client-side only and have no api counterpart.
 */

import type {
  ImpersonationUser,
  ImpersonationSession,
} from "@honocube/contracts";

export type { ImpersonationUser, ImpersonationSession };

export interface ImpersonationState {
  isImpersonating: boolean;
  session?: ImpersonationSession | null;
}

/**
 * Returns true if the session object represents an active impersonation session.
 */
export function isImpersonating(
  session?: ImpersonationSession | null
): boolean {
  if (!session) return false;
  if (!session.expiresAt) return true;
  return new Date(session.expiresAt).getTime() > Date.now();
}

/**
 * Formats a user-friendly descriptive label for the active impersonation session.
 */
export function formatImpersonationTitle(
  session: ImpersonationSession
): string {
  const targetUser = session.targetUser?.name || session.targetUser?.id;
  const targetTenant = session.targetTenantId;

  if (targetUser && targetTenant) {
    return `${targetUser} @ Tenant ${targetTenant}`;
  }
  if (targetUser) {
    return `User ${targetUser}`;
  }
  if (targetTenant) {
    return `Tenant ${targetTenant}`;
  }
  return "Tenant Workspace";
}
