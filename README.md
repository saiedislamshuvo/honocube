# Honocube Monorepo

Honocube is a lightweight, type-safe resource framework built on top of [Hono](https://hono.dev/) and [Drizzle ORM](https://orm.drizzle.team/).

> **Unreleased main:** this page describes current `main`, not yet
> published. npm `latest` for `@honocube/api` is **2.0.2**; the other
> `@honocube/*` packages/APIs here are not yet on npm, so install
> commands will not fetch this code until the next release. Clone the
> monorepo and use the workspace packages to try `main`.

## Project Structure

This monorepo is managed by [Turborepo](https://turbo.build/) and [Yarn Workspaces](https://yarnpkg.com/features/workspaces).

### Apps

- **`apps/docs`**: The comprehensive documentation site built with [Docusaurus](https://docusaurus.io/).

### Examples

- **[`examples/`](./examples)**: deployable API-only starters — [`api-workers`](./examples/api-workers) (Cloudflare Workers + D1) and [`api-node`](./examples/api-node) (Node/VPS with systemd + Caddy), API-key auth, guarded docs, migrations, tests.

### Packages

- **`packages/contracts`**: `@honocube/contracts` — dependency-free shared types, ports and pure helpers.
- **`packages/api`**: The server framework (`@honocube/api`) — resources, CRUD, query/search, and the kernel ports. Framework code is organized into `config`, `auth`, `kernel`, `policy`, `tenancy`, `data`, `http`, `events`, `extensions`, `infra` and `testing` modules; `core/factory.ts` is a thin public entrypoint.
- **Package schema contracts**: table factory implementations are grouped with each feature package; their exported paths and metadata should match their package before release.
- **`packages/audit`, `webhooks`, `metadata`**: feature packages with SQLite/PostgreSQL/MySQL table factories and persistence ports. Available stores depend on the package; inspect the package README and source before choosing an adapter.
- **Other optional feature packages**: backend capabilities behind ports. Memory-backed adapters are not a claim of complete production persistence; verify `src/` per package for delivered stores/adapters and dialect support.
- **`packages/core`**: `@honocube/core` — headless data layer, state machines, and theme contracts for the admin; contracts are shared, server API runtime is not imported.
- **`packages/app`**: `@honocube/app` — generic workspace shell + collection views on core + ui only; depends on no plugin. Plugin screens are opt-in via each plugin package's `./ui` subpath (e.g. `@honocube/audit/ui`); charts/scanner widgets live in `packages/ui-extras`, ERP widgets in `packages/pack-erp`.
- **`packages/ui`**: `@honocube/ui` — shadcn/ui presentation primitives; `packages/ui-extras` adds charts/barcode/QR, `packages/pack-erp` is an ERP domain pack built on core + ui.
- **`packages/cli`**: `@honocube/cli` — `honocube generate <plugin>` emits a plugin package's checked-in schema DDL into your migrations.
- **Plugin packages**: `audit`, `webhooks`, `automation`, `notifications`, `email`, `media`, `metadata`, `currency`, `domains`, `import`, `jobs` — opt-in, port-first; each has its own README. Access is fail-closed and tenant-scoped by default (currency is explicitly platform-global; `jobs` mounts no routes/UI and owns no tables — jobs are registered in code, the same for all tenants, over a pluggable `QueueAdapter`).
- **`packages/eslint-config`**: Shared ESLint configurations.
- **`packages/typescript-config`**: Shared TypeScript configurations.

Architecture boundaries and the package-extraction roadmap live in [`rfcs/`](./rfcs)
— start with [`rfcs/0002-kernel-boundaries.md`](./rfcs/0002-kernel-boundaries.md). The dated implementation addendum is at [`rfcs/implementation-status.md`](./rfcs/implementation-status.md). The original RFC documents remain design intent; the addendum distinguishes what currently ships from what remains planned.

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) v18+
- [Yarn](https://yarnpkg.com/) v1.22+

### Installation

```bash
yarn install
```

### Development & Documentation

Start the documentation site locally:

```bash
yarn dev
```

- **Docs**: [http://localhost:4000](http://localhost:4000) (`apps/docs` runs Docusaurus on port 4000)

### Testing

Run the automated integration test suite across all features:

```bash
yarn test
```

### Build

Build all packages and applications:

```bash
node node_modules/turbo/bin/turbo run build
```

## Documentation

For full documentation and guides, visit [honocube.com](https://honocube.com) or explore [`apps/docs`](./apps/docs).

---

Built with 🧡 by [Saied Islam Shuvo](https://github.com/saiedislamshuvo).
