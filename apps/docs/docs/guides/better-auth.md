# Authentication with Better Auth

Honocube ships **no auth of its own** — no sessions, passwords, 2FA, OAuth, or impersonation. Auth is a **port** (RFC 0002 P3): the kernel resolves *who is calling* through `AppConfig.auth`, and [Better Auth](https://www.better-auth.com/) fills it. The official adapter is **`@honocube/auth-better-auth`**.

---

## The ~20-line mount

```ts
import { createApp } from "@honocube/api";
import { createAuditFeature } from "@honocube/audit";
import { betterAuth } from "better-auth";
import { createBetterAuthAdapter } from "@honocube/auth-better-auth";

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
  features: [createAuditFeature({ store })],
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

## Securing admin routes

Every optional package's admin routes accept an `authorize` hook — run your Better Auth session check there:

```ts
createAuditFeature({
  store,
  authorize: async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    return session?.user?.role === "admin";
  },
});
```

---

## The adapter without the package

`createBetterAuthAdapter` is ~40 lines and types Better Auth **structurally** — `better-auth` is an optional peer and is never imported at runtime. If you'd rather not take the dependency, copy the adapter from `@honocube/auth-better-auth`'s source and fill `AppConfig.auth` yourself; the contract is the three hooks above.
