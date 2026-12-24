# @honocube/import

Declarative CSV/TSV import with FK resolution for HonoCube.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

> **Not yet published:** this package is part of unreleased
> `main`. The install command below will not fetch this code until
> the next release (npm `latest` for `@honocube/api` is **2.0.2**).
> Clone the monorepo and use the workspace package meanwhile.

## Install

```bash
npm install @honocube/import
```

## Usage

```typescript
import { createImportPlugin } from "@honocube/import";

const app = createApp({
  adapter,
  plugins: [createImportPlugin()],
});

// Then opt a resource in explicitly — config alone mounts nothing:
const products = app.defineResource({
  name: "products",
  table: productsTable,
  permissions: { import: "products:import" },
  methods: ["list", "detail", "create", "update", "delete", "import"],
  import: { lookupBy: "sku" },
  validator: productValidator,
});
```

## Notes

- One route: `POST /import { rows, dryRun?, mode? }`, JSON only — CSV/TSV parsing is the client's job (helpers are exported). Rows are capped by `import.maxRowsPerRequest` (default 100); chunk larger imports.
- `dryRun: true` is the preview: full validation, no writes/hooks/audit/naming consumption. Each row succeeds or fails independently with a per-row error report; field/tenant/workflow policy is enforced per row exactly like single creates.
- This package owns no tables — nothing to add to your schema (table-owning plugins use the [feature-tables gists](https://honocube.com/docs/guides/feature-tables)).

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
