# Authentication & Permissions

Honocube ships **no auth of its own** — no sessions, passwords, 2FA, OAuth, or impersonation machinery (RFC 0002 P3). What it ships is a two-tiered approach to *authorization*: declarative permissions and functional Row-Level Security (RLS) — both of which ask **your** auth layer who is calling.

## The auth port

Everything honocube knows about a caller comes through three optional hooks on `createApp`. Fill them from whatever you already use.

```typescript
createApp({
  adapter,
  auth: {
    /** Who is calling? Return null for unauthenticated. */
    resolve: (c) =>
      ({ id: string | number; roles?: string[]; tenantId?: string | number | null; [key: string]: unknown } | null),

    /** Which roles does this appContext carry? Used by RBAC. */
    getRole: (appContext) => string | string[] | null | undefined,

    /** Does this appContext hold `permission`? Used by declarative permissions. */
    can: (appContext, permission, record?) => boolean | Promise<boolean>,
  },
});
```

All three are optional, and the kernel falls back to conventions when one is missing:

| Hook | Used for | If omitted |
|---|---|---|
| `resolve` | Actor on audit entries | Falls back to `appContext.userId ?? appContext.user?.id ?? appContext.actorId ?? appContext.sub` |
| `getRole` | RBAC role matching | Reads `appContext.role` / `roles` / `user.role` / `user.roles` / `member.role` / `member.roles` |
| `can` | `permissions: { ... }` on a resource | **Required** if any resource declares `permissions` — otherwise the request fails with `Resource requires permission '…' but 'auth.can' is not configured in createApp.` |

The hooks are structural — `resolve` receives Hono's `Context` and the others receive whatever `getContext` returned. There is no interface to implement and no vendor type to satisfy.

:::note Two different `auth` configs
This page is about `createApp({ auth })` — the **server-side** question of *who is calling*. The admin/workspace layer has a separate `auth` config (`type: "bearer" | "cookie" | "custom"`, `getToken`, `loginUrl`, `logoutUrl`, `headerName`, `tokenPrefix`) that controls how the **browser attaches a token** to API calls. Most apps configure both: the client sends a token, the server resolves it.
:::

## Bring your own auth

If you already have a session mechanism, wiring it up is a handful of lines. Nothing about honocube needs to know what it is.

```typescript
import { createApp } from "@honocube/api";
import { verifyToken } from "./my-auth"; // whatever you already have

const app = createApp({
  adapter,

  auth: {
    resolve: async (c) => {
      const token = c.req.header("Authorization")?.replace(/^Bearer /, "");
      if (!token) return null;
      const session = await verifyToken(token); // JWT, DB lookup, introspection…
      if (!session) return null;
      return {
        id: session.userId,
        roles: session.roles,
        tenantId: session.tenantId ?? null,
        // spread anything else you want on appContext
        ...session,
      };
    },
    getRole: (ctx) => ctx.user?.role,
    can: (ctx, permission) => ctx.user?.permissions?.includes(permission) ?? false,
  },

  getContext: async (c) => ({ user: c.get("user") }),
});
```

The same three hooks cover every common setup:

| You already use | Fill `resolve` with | Fill `getRole` / `can` with |
|---|---|---|
| A hand-rolled JWT | `verify(token)` → claims | claims' `role` / `scope` fields |
| [Lucia](https://lucia-auth.com/) | `auth.validateSession(cookie)` | session → user → role lookup |
| [Passport.js](http://www.passportjs.org/) | `c.get("passport")` / `req.user` | `req.user.roles` |
| [Clerk](https://clerk.com/) | `clerkClient.verifyToken(...)` | `sessionClaims.metadata` |
| [Auth.js / NextAuth](https://authjs.dev/) | `auth()` from the route | `session.user.role` |
| [Better Auth](https://www.better-auth.com/) | `auth.api.getSession({ headers })` | see the [Better Auth guide](../guides/better-auth.md) |

If you prefer middleware to a hook, standard Hono middleware works too — run it before honocube and stash the result on the context.

## Global Configuration

Security logic is primarily configured in `createApp`.

```typescript
export const { defineResource } = createApp({
  // ...
  auth: {
    // 1. Functional permission check
    can: async (context, permission, record) => {
      // Logic to check if user has 'permission'
      // Optionally check against 'record' for specific objects
      return context.user?.permissions.includes(permission);
    },
  },
  // Provide the user context from Hono
  getContext: async (c) => ({
    user: c.get('user'),
  }),
});
```

## Fail-closed by default

A resource with no `roles`, `permissions`, or `authorize` policy denies every operation. "Not configured" never means "public". To serve a resource without authentication, say so explicitly:

```typescript
export const postsResource = defineResource({
  name: "posts",
  public: true, // unauthenticated access, on purpose
  // ...
});
```

A `roles`/`permissions` map that only names some actions does not open the others. Custom `actions` go through the same check (mapped by HTTP method), and plugin-package admin routes (audit logs, webhooks, …) likewise deny when their `authorize` hook is omitted unless the plugin is created with `public: true`.

## Declarative Permissions

You can assign permission strings to each action in a resource.

```typescript
export const postsResource = defineResource({
  name: "posts",
  permissions: {
    list: "posts.view",
    create: "posts.create",
    update: "posts.edit",
    delete: "posts.delete",
  },
});
```

When a request is made, Honocube will call the `auth.can` function provided in `createApp` with the corresponding string.

## Row-Level Security (authorize)

For fine-grained control (e.g., "users can only edit their own posts"), use the `authorize` callback.

```typescript
export const postsResource = defineResource({
  name: "posts",
  // ...
  authorize: async (context, action, record) => {
    if (action === "update" || action === "delete") {
      return record.authorId === context.user.id;
    }
    return true;
  },
});
```

## Mandatory Scoping

While `authorize` checks individual records, `scope` filters the database query itself. This is more efficient for `list` operations as it prevents unauthorized records from even being fetched.

```typescript
export const postsResource = defineResource({
  name: "posts",
  // ...
  scope: (cols, { eq }, context) => {
    // Only return posts belonging to the current user
    return eq(cols.authorId, context.user.id);
  },
});
```

## Middleware

You can also apply standard Hono middleware at the app or resource level:

```typescript
export const app = createApp({
  adapter,
  middleware: [
    jwt({ secret: process.env.AUTH_SECRET! }),
  ],
  getContext: async (c) => ({
    user: c.get("jwtPayload"),
  }),
  auth: {
    getRole: (ctx) => ctx.user?.role,
    can: (ctx, permission) => ctx.user?.permissions?.includes(permission) ?? false,
  },
});
```

Global middleware protects the resource routes, composed OpenAPI routes and plugin management routes; resource-level `middleware` applies only to that resource. This is a Hono middleware demonstration (the corresponding `hono/jwt` import supplies `jwt`), not a complete session or permission implementation.

Next, learn how to handle [File Uploads](./uploads.md).
