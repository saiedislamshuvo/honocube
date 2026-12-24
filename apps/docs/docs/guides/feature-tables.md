---
title: Feature Tables (Ports, Gists, Adapters)
---

import KernelTableGists from './_kernel-table-gists.md';

# Feature tables: ports, gists, adapters

Honocube's kernel owns **no schema by default**, and no feature creates
tables behind your back — there is no runtime DDL anywhere. When a
feature needs a table (idempotency, naming counters, audit logs, …),
it follows one pattern, modelled on Better Auth:

1. **Typed port** — a small interface in the feature package (or
   `@honocube/contracts` for kernel seams). Tenant scope is explicit on
   every method; there is no `any` in the signatures.
2. **Schema gist** — copy-paste Drizzle table definition plus matching
   SQL, per dialect (PostgreSQL / MySQL / SQLite-D1), side by side on
   this page. You add it to *your* schema and run *your* migration.
3. **Reference Drizzle adapter** — shipped, typed, and accepts *your*
   table object. A mismatched table is a compile error, not a runtime
   surprise.
4. **Column mapping** — if your existing table uses different JS
   property names, map them instead of implementing the whole port:

   ```ts
   const store = createPostgresIdempotencyStorage({
     db,
     table: myIdempotencyTable,
     columns: { key: "idemKey", expiresAt: "expiry" },
   });
   ```

   Optional per-field value transformers cover storage-shape
   differences (JSON text vs native JSON, epoch ms vs `Date`,
   boolean vs `0`/`1`).
5. **Explicit store choice** — no silent in-memory fallback. You pass
   the store you mean; memory stores exist only when you choose them
   explicitly (and are refused on multi-instance/workers deployments).

A **factory** (`declareSqliteIdempotencyTable()` and friends) is kept
as a convenience for declaring the same table in code. The gist and
the factory are generated from one source, so they cannot disagree —
if you rename a table or a column, edit your copy of the gist and map
the adapter to it; you own the table.

Naming: kernel tables keep the `honocube_` prefix
(`honocube_idempotency`, `honocube_naming_counter`,
`honocube_write_guard`); plugin tables use plain feature names
(`audit_logs`, `notifications`, …).

## Kernel tables

<KernelTableGists />

## Plugin tables

Plugin table gists (audit, webhooks, custom-fields, notifications,
automation, media, email, domains, currency) land here as each plugin
is converted to this pattern. Until then, each plugin's README
documents its current schema factories.
