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

Import configuration does **not** live on the resource. The resource
declares data and rules; a `defineImport` descriptor declares the
file shape, and the plugin serves it:

```typescript
import { createImportPlugin, defineImport } from "@honocube/import";

const workOrderImport = defineImport({
  name: "work-orders",
  sheets: [
    { sheet: "Work Orders", resource: "workOrders", lookupBy: "number",
      columns: { "WO No": "number", Customer: "customerName" },
      updateWhen: { status: "draft" }, protect: ["createdBy"] },
    { sheet: "Items", resource: "workOrderItems",
      lookupBy: ["workOrderNumber", "lineNo"],
      columns: { "WO No": "workOrderNumber", Product: "productSku", Qty: "qty",
                 Tags: { field: "tags", split: ",", to: "itemTags",
                         valueField: "tag", linkField: "workOrderNumber",
                         linkFrom: "workOrderNumber" } },
      foreign: { productSku: { resource: "products", by: "sku", create: false } },
      dynamic: [{ pattern: "price_{currency}", to: "itemPrices",
                  keyField: "currencyCode", valueField: "amount",
                  linkField: "workOrderNumber", linkFrom: "workOrderNumber",
                  keys: ["BDT", "USD"] }] },
  ],
});

const app = createApp({
  adapter,
  plugins: [createImportPlugin({ imports: [workOrderImport], authorize })],
});
```

One descriptor mixes, in a single import: flat fields, nested
multi-sheet workbooks (parent sheet first, children linked by
business key), dynamic pivot columns for any foreign table
(`price_BDT`, `price_USD`, …), separated values in one cell
(`split: ","`), and foreign lookups — resolve-only by default,
`create: true` pre-creates missing foreign records. Template shape
is developer-controlled (header aliases, order, sample, required)
or generated from the resource fields.

## Routes

- `GET /imports/:name/template?format=json|csv|xlsx` — template download.
- `POST /imports/:name/preview { sheets: { [sheet]: rows[] } }` — dry-run.
- `POST /imports/:name/run { sheets, mode?, async? }` — import;
  `?format=errors-csv` downloads error rows. With a jobs client
  (`createImportPlugin({ jobs })`), `async: true` enqueues an
  `import.run` job (register `createImportRunJob` in your runner).
- Flat route per resource: `POST /<resource>/import { rows, dryRun?, mode? }`
  using that resource's sheet from the descriptor.

## Notes

- Backend accepts JSON rows only — CSV/TSV/Excel parsing is the
  client's job (`parseCsv`, `parseWorkbook`, and the
  `@honocube/import/ui` dialog with sheet mapping + error download).
- Every row writes through the same kernel pipeline as batch
  (authorize, field policy, workflow, validation, audit/outbox,
  tenancy) — batch is the developer API for known ids, import is
  the end-user file surface with lookup matching, mapping, dry-run
  preview, and partial success with per-row errors.
- `updateWhen` skips existing records that do not match (reported as
  skipped, not errors); `protect` fields are never overwritten on
  update; unchanged rows are skipped by default.
- Rows are chunked by `maxRowsPerRequest` (default 100) per sheet.
- This package owns no tables.

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
