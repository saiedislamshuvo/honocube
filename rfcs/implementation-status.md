# Honocube API and package extraction status

**Updated:** 2026-12-15

This addendum records the current implementation state. RFCs 0001–0003 remain
architectural intent, not a release date or a promise that every optional
package is complete.

## Framework API — implemented

`@honocube/api` is an ESM-only resource framework built on Hono and Drizzle.
It is a dependency-light kernel: Hono, Drizzle and Zod are peers (Zod is
optional for consumers using Standard Schema). `@honocube/contracts` has no
runtime package dependencies and supplies shared types, ports and pure
helpers.

Resource composition is now organized around the extracted modules below:

| Module | Responsibility |
|---|---|
| `config/` | App defaults, metadata symbols and composition |
| `plugin/` | Plugin registration, startup validation and shared fail-closed route guard |
| `auth/` | Actor and permission boundaries |
| `kernel/` | Universal resource operations and projection |
| `policy/` | Role/permission, field and workflow enforcement |
| `tenancy/` | Tenant resolution and scope predicates |
| `data/` | Adapter and execution strategies |
| `http/` | API composition, SSE and transport details |
| `events/` | Sanitized mutation event delivery |
| `extensions/` | Audit/outbox seams |
| `infra/` | Cache, idempotency, rate limiting and logging |
| `testing/` | Development-only test harness |

`core/factory.ts` is the thin public entrypoint. Complexity is implemented in
the extracted modules, not moved into application-owned invoice, checkout or
warehouse code.

## Plugin contract — implemented (epic #384)

The former "feature" seam is now the public **plugin** contract
(`packages/contracts/src/plugin.ts`, plugin API version 1): typed
`Plugin`/`PluginContext`/`definePlugin` with no `any` in public signatures,
declared name/capabilities/permissions/route prefixes validated at startup
(duplicates, prefix collisions, apiVersion mismatch and undeclared seams
fail composition), and one shared fail-closed route guard applied by the
kernel to every plugin route. All ten first-party packages are plugins
(`create*Plugin`, registered via `createApp({ plugins })`); there are no
deprecated `create*Feature` aliases. Plugins are in-process trusted code —
no sandbox; capabilities are for correctness/audit, not isolation. The
import executor remains an internal-only extension, not public contract.
Epic #384 also landed: method registry as single source of truth,
fail-closed access defaults, one shared write pipeline, removal of
toggle/`/stats`/import template/import jobs, workflow transition endpoint
and batch family, and a single `POST /import` route plus soft-delete
restore. See `apps/docs/docs/guides/writing-plugins.md`.

## Optional packages — partial, not uniformly complete

`@honocube/audit`, `@honocube/webhooks` and `@honocube/custom-fields` expose
SQLite, PostgreSQL and MySQL table factories with matching source files.
Other optional packages are **not consistently persistent implementations**;
do not assume they have production Drizzle adapters, complete rule stores or
generated migration support beyond the files they ship. Table-source presence
is checked by package contracts; dialect-specific runtime compatibility and
daemon/recovery behavior are not implied by that check. When an adapter is
absent, memory-backed behavior is clearly labeled, not advertised as
production persistence.

`@honocube/contracts` includes tests for schema-source exports, repository
metadata and kernel/core dependency boundaries. Passing TypeScript builds and
runtime regression tests do not certify every optional plugin store for
production; only the delivered ports and tested adapters are supported.

standalone experiments. The experimental in-repo `examples/crm` application was
removed in #380; no example application is maintained or built by this workspace.
Any external consumer acceptance results are scoped to the behavior actually
executed and do not establish complete production-readiness.

## Remaining roadmap — not done

- Complete persistence stores and multi-dialect generated schemas for all
  optional packages that need them (this is not an API requirement).
- Final domain/admin extraction and example applications built only from
  kernel, ports and optional plugin packages.
- Document and verify this module and package status alongside CI parity.
- Consumer storefront checkout, invoice, return and refund implementations.
  The separately maintained commerce scaffold still references an older API
  tarball and contains endpoint stubs; it is not a workspace-built current
  application or a production storefront.

The presence of a table factory does not imply a corresponding rule
repository or service adapter already exists. That distinction remains a
central constraint (no fake persistence or vendor implementation).

## Workflow and realtime invariants preserved during extraction

- Single, batch and nested mutations share authorization, tenancy and field
  access rules.
- Cached records are re-authorized with the current caller and source-row
  policy, not served on stale identities alone.
- SSE is opt-in and audience-scoped by trusted resource tenancy. A query
  parameter cannot grant arbitrary cross-tenant access.
- Subsidiary expansion only works on declared hierarchical master-data
  resources, optionally guarded with `authorizeSubsidiaryExpansion`.
- Export and error contracts never expose internal SQL error details.
