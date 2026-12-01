/**
 * Impersonation session contracts. The manager implementation is temporary —
 * Phase 4 replaces it with a Better Auth adapter (RFC 0002 P3).
 */

export interface ImpersonationUser {
  id: string | number;
  name: string;
  email?: string;
  role?: string;
  roles?: string[];
  tenantId?: string | number;
  [key: string]: unknown;
}

export interface ImpersonationSession {
  id: string;
  originalUser: ImpersonationUser;
  targetUser?: ImpersonationUser;
  targetTenantId?: string | number;
  reason?: string;
  startedAt: string;
  expiresAt?: string;
  metadata?: Record<string, unknown>;
}
