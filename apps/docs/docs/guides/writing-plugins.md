---
title: Writing plugins
---

# Writing plugins

Plugins are how optional capability is added to Honocube — the first-party
packages (`@honocube/audit`, `@honocube/webhooks`, …) and your own code use
the exact same contract. A plugin is registered explicitly; nothing is
mounted unless you pass it:

:::warning Unreleased main
These docs describe the current `main` branch, which is **not yet
published**. npm `latest` for `@honocube/api` is **2.0.2**, and the
other `@honocube/*` packages and APIs described here are not yet on
npm — install commands will not fetch the code these pages describe
until the next release. To try `main`, clone the monorepo and use
the workspace packages; expect breaking changes before release.
:::

```ts
import { createApp } from "@honocube/api";
import { createAuditPlugin, createMemoryAuditLogStore } from "@honocube/audit";

const { defineResource, defineApi } = createApp({
  adapter,
  plugins: [createAuditPlugin({ store: createMemoryAuditLogStore() })],
});
```

## Trust model — read this first

Plugins are **in-process trusted code. There is no sandbox.** A plugin runs
with the same privileges as your application: it can read configuration,
open network connections, and write to any store it is handed. Declared
capabilities exist for correctness and auditability — so operators can see
what a plugin hooks into and composition can reject collisions — **not for
isolation**. Install only plugins you trust, exactly as you would any other
dependency.

## The contract

```ts
import { definePlugin } from "@honocube/api";

export const statusPlugin = definePlugin({
  name: "example-status",          // unique; duplicates fail startup
  version: "0.1.0",                // your plugin's own version
  apiVersion: 1,                   // plugin API version you wrote against
  capabilities: {
    routes: [{ prefix: "/example-status" }],
    auditSink: true,
    events: true,
  },
  permissions: ["example-status:read"],
  authorization: { public: true }, // see "Authorization" below
  auditSink(entry) {
    // receives kernel audit entries for every mutation
  },
  register(ctx) {
    ctx.eventBus?.subscribe("*", (event) => { /* … */ });
    ctx.app.get("/example-status", (c) =>
      c.json({ ok: true, resources: Object.values(ctx.resources).map((r) => r.name) })
    );
  },
});
```

The full typed contract (`Plugin`, `PluginContext`, `PluginCapabilities`)
lives in `@honocube/contracts` and is re-exported from `@honocube/api`.
There is no `any` in the public signatures.

### Lifecycle

- `register(ctx)` is called **once, synchronously, at app assembly**
  (`defineApi`). Mount routes and subscribe to events there.
- `ctx.app` is a guarded app surface: routes registered on it run the app's
  global middleware, context resolution, and your declared authorization
  before your handler.
- `ctx.resources` is a read-only registry of resource **names and paths
  only**. Backend internals (tables, columns, policy) are deliberately not
  exposed.
- `ctx.eventBus` is present when realtime is enabled.
- `ctx.afterCommit(tx, handler)` enqueues work to run after a mutation
  transaction commits.

### Seams

A plugin may implement any of these kernel seams — each must be declared in
`capabilities`, or composition fails at startup:

| Seam | Capability | When it runs |
|---|---|---|
| `auditSink(entry)` | `auditSink: true` | On every mutation, with the built audit entry (diffs included) |
| `outboxSink(entry, tx, c, appContext)` | `outboxSink: true` | Inside the mutation transaction |
| `afterCommit(entry, c, appContext)` | `outboxSink: true` | After the mutation transaction commits |
| `validateWrite(data, { resource, action })` | `validateWrite: true` | Before create/update writes; `{ valid: false }` rejects with 422 |

### Authorization — fail-closed

Plugin routes deny by default. Declare one of:

```ts
authorization: {
  authorize: (c, appContext) => appContext.user?.role === "admin",
}
```

or, only when the routes are genuinely public:

```ts
authorization: { public: true }
```

Without either, every plugin route answers `403`. The kernel applies the
shared guard (`createPluginRouteGuard`, also exported for plugins that
mount routes through other surfaces) to every route you register on
`ctx.app`.

### Tenancy

Derive tenant scope from the resolved request context only
(`c.get("appContext")`) — never from query parameters or request bodies.
Client-supplied tenant ids are how cross-tenant leaks happen; first-party
plugins ignore them and yours must too.

### Storage

The kernel owns no schema. If your plugin needs persistence, define a small
store **port** (interface), ship a memory adapter for tests/demos, and let
consumers bring their own adapter or generated schema. Never force a
consumer to create tables to boot your plugin.

## Startup validation

Composition (`createApp` / `defineApi`) rejects, with a clear error:

- duplicate plugin `name`s;
- an `apiVersion` that does not match the kernel's plugin API version;
- a seam implemented but not declared in `capabilities`;
- route prefixes that collide with another plugin's declared prefix
  (each prefix is owned by exactly one plugin);
- malformed names, prefixes, or permission strings.

## Versioning and deprecation policy

- `apiVersion` versions the **plugin contract**, separately from package
  versions. This release speaks plugin API version **1**.
- Within an API version, the contract only grows additively: new optional
  fields and seams may be added; existing signatures do not change.
- A breaking contract change increments `apiVersion`. A plugin declaring an
  older or newer version than the kernel fails startup immediately with a
  message naming both versions — never a silent misbehavior at runtime.
- Deprecated contract surface is announced in release notes at least one
  minor release before removal, and removal only happens together with an
  `apiVersion` increment.
- Plugin authors should declare the exact `apiVersion` they tested against
  and their own `version` for diagnostics.

## What is not public

The import executor seam (`@honocube/import`) receives kernel-owned
internals (adapter, write pipeline, tenancy) and is an **internal**
extension, not part of the public contract. Third-party plugins must not
depend on it; if you need import-like behavior, build on the public seams
above or open an issue describing the capability you need.
