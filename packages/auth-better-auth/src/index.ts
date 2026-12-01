/**
 * @honocube/auth-better-auth — a thin adapter that fills the kernel's
 * `AppConfig.auth` surface from a Better Auth instance (RFC 0002 P3,
 * RFC 0003 Phase 4.3).
 *
 * Honocube ships no auth of its own — sessions, passwords, 2FA, OAuth and
 * impersonation are Better Auth's (with its plugins). This adapter only
 * translates "who is calling" into the kernel's auth hooks. `better-auth`
 * is an optional peer: the adapter types it structurally and never imports
 * it at runtime.
 */

/** Structural slice of `betterAuth()`'s instance this adapter needs. */
export interface BetterAuthLike {
  api: {
    getSession: (opts: {
      headers: Headers | Record<string, string>;
    }) => Promise<BetterAuthSession | null>;
  };
}

export interface BetterAuthSession {
  user: {
    id: string | number;
    role?: string | string[];
    tenantId?: string | number | null;
    [key: string]: unknown;
  };
  session?: Record<string, unknown>;
}

export interface BetterAuthAdapterOptions {
  /** Map a Better Auth user to honocube roles (RBAC `getRole`). */
  getRoles?: (user: BetterAuthSession["user"]) => string[] | string | null | undefined;
  /** Map a Better Auth user to a tenant id (tenancy fallback). */
  getTenantId?: (
    user: BetterAuthSession["user"]
  ) => string | number | null | undefined;
  /** Optional permission check (RBAC `can`) — e.g. role/policy based. */
  can?: (
    appContext: any,
    permission: string,
    record?: any
  ) => boolean | Promise<boolean>;
}

/** The kernel's `AppConfig.auth` shape this adapter produces. */
export interface HonocubeAuthConfig {
  resolve: (c: any) => Promise<any | null>;
  getRole: (appContext: any) => string | string[] | null | undefined;
  can?: (
    appContext: any,
    permission: string,
    record?: any
  ) => boolean | Promise<boolean>;
}

/**
 * Fills `createApp({ auth })` from a Better Auth instance:
 *
 * ```ts
 * const auth = betterAuth({ emailAndPassword: { enabled: true } });
 * const app = createApp({
 *   auth: createBetterAuthAdapter(auth, {
 *     getRoles: (user) => user.role,
 *     getTenantId: (user) => user.tenantId ?? null,
 *   }),
 *   features: [ ... ],
 * });
 * ```
 */
export function createBetterAuthAdapter(
  auth: BetterAuthLike,
  options: BetterAuthAdapterOptions = {}
): HonocubeAuthConfig {
  return {
    async resolve(c: any) {
      const headers: Headers | Record<string, string> =
        c?.req?.raw?.headers ?? c?.req?.header ?? {};
      const session = await auth.api.getSession({ headers });
      if (!session?.user) return null;
      const user = session.user;
      return {
        ...user,
        id: user.id,
        roles:
          options.getRoles?.(user) ??
          (Array.isArray(user.role) ? user.role : user.role ? [user.role] : undefined),
        tenantId: options.getTenantId?.(user) ?? user.tenantId ?? null,
        session: session.session,
      };
    },

    getRole(appContext: any) {
      const user = appContext?.user ?? appContext;
      return (
        options.getRoles?.(user) ??
        (Array.isArray(user?.role) ? user.role : user?.role) ??
        null
      );
    },

    ...(options.can ? { can: options.can } : {}),
  };
}
