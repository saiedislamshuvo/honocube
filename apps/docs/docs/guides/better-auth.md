# Authentication with Better Auth

Honocube ships **no auth of its own** — no sessions, passwords, 2FA, OAuth, or impersonation. Auth is a **port** (RFC 0002 P3): the kernel resolves *who is calling* through [`AppConfig.auth`](../core-concepts/auth.md), and [Better Auth](https://www.better-auth.com/) is one of several ways to fill it.

This page is the Better Auth recipe. The port itself — and how to fill it from Lucia, Passport, Clerk, Auth.js, or a hand-rolled JWT — is covered in [Authentication & Permissions → Bring your own auth](../core-concepts/auth.md#bring-your-own-auth).

---

## The ~20-line mount

```ts
import { createApp } from "@honocube/api";
import { createAuditPlugin } from "@honocube/audit";
import { betterAuth } from "better-auth";
import { createBetterAuthAdapter } from "./better-auth-adapter"; // ~30 lines — see below

const auth = betterAuth({
  emailAndPassword: { enabled: true },
  // plugins: [admin(), twoFactor(), ...] — see below
});

const app = createApp({
  adapter, // your Drizzle adapter
  auth: createBetterAuthAdapter(auth, {
    getRoles: (user) => (user.role ? [String(user.role)] : []),
    getTenantId: (user) => user.tenantId ?? null,
  }),
  plugins: [createAuditPlugin({ store })],
  tenancy: { field: "tenantId" },
});

const api = app.defineApi({ posts: app.defineResource({ /* ... */ }) });
```

That's the whole integration. The adapter translates Better Auth's `getSession({ headers })` into the kernel's three hooks:

| Kernel hook (`AppConfig.auth`) | Filled by |
|---|---|
| `resolve(c)` | `auth.api.getSession({ headers })` → `{ id, roles, tenantId, ...user }` — used for **audit actor** resolution |
| `getRole(appContext)` | your `getRoles` mapping — used by RBAC |
| `can(appContext, permission, record)` | optional — policy/role checks (or leave to `authorize()` hooks) |

Actor resolution order (audit trail): explicit `audit.getActorId` hook → `auth.resolve` → appContext heuristic. Mount the port and the heuristic never runs.

---

## The features you were looking for live in Better Auth plugins

Everything auth-shaped is one `plugins: [...]` line away — honocube deliberately owns none of it:

| You wanted | Better Auth plugin | Notes |
|---|---|---|
| **Impersonation** | `admin()` plugin | Admins impersonate users; the session carries the impersonator. Stamp `impersonatorId` on honocube audit entries via `audit.getActorId`/`metadata` if you want it in the trail |
| **2FA / TOTP** (issue #153) | `twoFactor()` plugin | TOTP + recovery codes out of the box |
| **OAuth / social login** | `socialProviders` config | Google, GitHub, … |
| **Password reset, email verification** | built-in + plugins | — |
| **Organizations / teams** | `organization()` plugin | Pair with honocube tenancy via `getTenantId` |

```ts
import { betterAuth } from "better-auth";
import { admin, twoFactor, organization } from "better-auth/plugins";

const auth = betterAuth({
  emailAndPassword: { enabled: true },
  socialProviders: { google: { clientId: "...", clientSecret: "..." } },
  plugins: [admin(), twoFactor(), organization()],
});
```

---

## Tenancy from the session

```ts
createApp({
  auth: createBetterAuthAdapter(auth, {
    getTenantId: (user) => user.tenantId ?? null,
  }),
  tenancy: {
    field: "tenantId",
    // Optional: resolve from a header first (custom domains, previews),
    // falling back to the session via appContext.
    resolve: (c, appContext) =>
      c.req.header("x-organization-id") ?? appContext?.tenantId ?? null,
  },
});
```

The kernel's tenant resolution runs *after* your `tenancy.resolve` hook; `auth.resolve`'s `tenantId` lands in `appContext` when you wire `getContext` to include it (e.g. `getContext: async (c) => (await auth.api.getSession({ headers: c.req.raw.headers }))?.user ?? {}`).

---

```ts
createApp({
  adapter,
  middleware: [async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "Unauthenticated" }, 401);
    c.set("sessionUser", session.user);
    await next();
  }],
  getContext: (c) => ({ user: c.get("sessionUser") }),
  auth: createBetterAuthAdapter(auth, {
    getTenantId: (user) => user.tenantId ?? null,
  }),
  tenancy: {
    field: "tenantId",
    // Read only the validated session context, not a client-selected tenant.
    resolve: (_c, appContext) => appContext?.user?.tenantId ?? null,
  },
});
```

For dynamic organizations, a custom `tenancy.resolve` hook must validate the caller's membership before returning the selected tenant. Supplying `auth.resolve` alone does not populate `getContext`; the two hooks occupy separate configuration ports.

---

## Securing plugin-management routes

Every optional package's management routes accept an `authorize` hook — run your Better Auth session check there:

```ts
createAuditPlugin({
  store,
  authorize: async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    return session?.user?.role === "admin";
  },
});
```

---

## Realtime access

SSE is disabled unless `createApp({ realtime: true })` / `realtime: { enabled: true }` is configured or an event bus is explicitly supplied. Resource-level event delivery defaults on when an app event bus exists; `realtime: false` / `{ enabled: false }` disables it per resource. The platform resolves each resource's tenancy and field-read policy for the connected request; `/events?tenantId=...` is rejected, not used to impersonate another tenant. This does not replace authentication on the composed app and resource real-time policies.

---

## The adapter

There is no honocube package to install — the adapter is ~30 lines, types Better Auth **structurally** (`better-auth` is never imported at runtime), and returns a plain `AppConfig.auth` object that `createApp` type-checks for you. Drop this in as `better-auth-adapter.ts`:

```typescript
/**
 * Fills `createApp({ auth })` from a Better Auth instance.
 * Better Auth is typed structurally — never imported at runtime.
 */

/** Structural slice of `betterAuth()`'s instance this needs. */
export interface BetterAuthLike {
  api: {
    getSession: (opts: {
      headers: Headers | Record<string, string>;
    }) => Promise<{ user: BetterAuthUser; session?: Record<string, unknown> } | null>;
  };
}

export interface BetterAuthUser {
  id: string | number;
  role?: string | string[];
  tenantId?: string | number | null;
  [key: string]: unknown;
}

export interface BetterAuthAdapterOptions {
  /** Map a Better Auth user to honocube roles (RBAC `getRole`). */
  getRoles?: (user: BetterAuthUser) => string[] | string | null | undefined;
  /** Map a Better Auth user to a tenant id (tenancy fallback). */
  getTenantId?: (user: BetterAuthUser) => string | number | null | undefined;
  /** Optional permission check (declarative `permissions` / `auth.can`). */
  can?: (appContext: any, permission: string, record?: any) => boolean | Promise<boolean>;
}

export function createBetterAuthAdapter(
  auth: BetterAuthLike,
  options: BetterAuthAdapterOptions = {}
) {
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
```

That is the entire integration surface. Because it returns the object literal rather than a separately-declared type, `createApp` checks it against `AppConfig.auth` at compile time — if honocube ever changes a hook signature, your build breaks instead of silently mis-resolving actors.

If you'd rather not copy even this, skip the function entirely and put the three hooks straight into `createApp({ auth })` — see [Bring your own auth](../core-concepts/auth.md#bring-your-own-auth).

## D1 performance: cookie cache + one joined membership query

On Workers + D1, enable Better Auth's cookie cache so session
resolution usually skips the database, and load organization
memberships (with role) in **one joined query**, cached briefly with
`cacheAuthLoader` from `@honocube/api`:

```ts
const auth = betterAuth({
  session: { cookieCache: { enabled: true, maxAge: 5 * 60 } },
  // ...
});

import { cacheAuthLoader } from "@honocube/api";

const loadMemberships = cacheAuthLoader(async (userId: string) =>
  db.select({ orgId: member.organizationId, role: member.role, name: organization.name })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId)),
);
```

Never loop member rows issuing one query per organization, and reuse
the resolved memberships from request context in `/me` endpoints
instead of querying again.
