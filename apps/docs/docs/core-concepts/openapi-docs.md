# OpenAPI Documentation

HonoCube includes a built-in, zero-dependency **OpenAPI 3.1.0 specification generator** and a **self-contained docs viewer** (no CDN, works offline/CSP). Pass `docs.scriptUrl` with a Scalar script you self-host to opt into the Scalar renderer.

It generates standard OpenAPI metadata by introspecting your Drizzle tables and Standard Schema (Zod, Valibot, ArkType) validators—requiring zero duplicate route schemas or JSDoc annotations.

---

## Quick Setup

Enable documentation in `app.defineApi` with a single configuration option:

```typescript
import { app } from "./app"; // createApp({ adapter, runtime, ... })
import { postsResource, usersResource } from "./resources"; // app.defineResource(...)

export const api = app.defineApi(
  {
    posts: postsResource,
    users: usersResource,
  },
  {
    docs: {
      // Fail-closed: docs require an authorize hook (or explicit public: true).
      authorize: async (c, appContext) => appContext?.role === "admin",
      path: "/docs",            // Docs UI endpoint (self-contained by default)
      specPath: "/openapi.json", // Raw OpenAPI 3.1 JSON endpoint
      title: "My Application API",
      version: "1.0.0",
      description: "Production API services built with HonoCube",
    },
  }
);
```

When you start your server:
- Open `http://localhost:3000/docs` to view the operation list (rendered from the spec, same origin). For the interactive Scalar dashboard, self-host its script and set `docs.scriptUrl: "/assets/scalar.js"`.
- Fetch `http://localhost:3000/openapi.json` to inspect the raw OpenAPI 3.1.0 JSON document.

---

## Configuration Options

Pass an object to `docs` in `app.defineApi`:

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `enabled` | `boolean` | `true` | Set to `false` to disable docs in production or testing. |
| `path` | `string` | `"/docs"` | The path where the docs UI is served. |
| `scriptUrl` | `string` | `undefined` | Self-hosted Scalar script URL. Omitted = built-in viewer, zero external requests. |
| `specPath` | `string` | `"/openapi.json"` | The path where the OpenAPI JSON schema is served. |
| `title` | `string` | `"HonoCube API"` | The title displayed in the API documentation. |
| `version` | `string` | `"2.0.2"` | The semantic API version in the OpenAPI metadata. Set it to your API's version. |
| `description`| `string` | `undefined` | High-level summary of the API. |
| `specUrl` | `string` | `undefined` | External URL (e.g., CDN or S3) to load the spec from instead of generating locally. |
| `include` | `string[]` | `undefined` | Whitelist specific resource keys to document, omitting internal tables. |
| `authorize` | `(c, appContext) => boolean` | `undefined` | Guards docs/spec routes. Without it (and without `public: true`) both answer 403. |
| `public` | `boolean` | `false` | Explicitly serve docs/spec without authorization. |

`docs: true` enables the routes but stays fail-closed: without `authorize` or `public: true` they answer 403. Hidden and field-restricted (`fields` read/write rules) fields are stripped from the published schemas.

---

## What Gets Documented Automatically

HonoCube inspects your resource configuration and generates:

1. **Operations**:
   - `GET /` — List records (documents pagination, sorting, search `q`, and allowed filter fields).
   - `POST /` — Create record (documents request body schema and `Idempotency-Key` header).
   - `GET /:id` — Get single record with path parameter `{id}`.
   - `PATCH /:id` — Update record with partial validator schema.
   - `DELETE /:id` — Delete record.
   - `GET /aggregate` — Documented if `aggregate.enabled` is configured.
   - `PATCH /batch-update` and `POST /batch-delete` — Documented if batch methods are allowed.

2. **Schemas (`components.schemas`)**:
   - **Data Models**: Inferred directly from Drizzle table columns (`text` → `string`, `integer` → `integer`, `timestamp` → `date-time`, etc.).
   - **Request Bodies**: Inferred from your `validator` (Standard Schema / Zod).
   - **Envelopes**: Standard success envelopes and `{ success: false, error: { code, message, details } }`.
   - **Pagination**: `PaginationMeta` (`total`, `limit`, `nextCursor`, `hasNext`, etc.).

3. **Operational headers**:
   - `Idempotency-Key` (in request) and `Idempotent-Replayed` (in response) when idempotency is enabled.
   - `RateLimit-Limit`, `RateLimit-Remaining`, and `RateLimit-Reset` when rate limiting is enabled.

---

## Global documentation middleware

The composed `createApp({ middleware, getContext })` pipeline also guards `/docs` and `/openapi.json`, and the docs `authorize` hook receives the resolved app context. Schema discovery is never open by default.

## Zero Startup Overhead & Edge Memory Safety

### Lazy Spec Generation
To prevent boot latency or memory spikes in serverless environments (Cloudflare Workers, AWS Lambda, Vercel Edge):
- The OpenAPI specification is **lazily generated** on the very first request to `/openapi.json`.
- Standard API requests (`POST /orders`, `GET /users`) never trigger the documentation generator and incur 0ms overhead.

### Static CDN Mode
In ultra-constrained environments, you can host your `openapi.json` statically on a CDN and instruct the docs UI to point directly to it:

```typescript
export const api = app.defineApi(resources, {
  docs: {
    // Still fail-closed: specUrl changes where the spec is loaded
    // from, not who may open the docs UI.
    authorize: (_c, ctx) => ctx?.role === "admin",
    specUrl: "https://cdn.example.com/specs/v1/openapi.json",
  },
});
```
When `specUrl` is provided, HonoCube does not compute or store any OpenAPI schema in server RAM.

---

## Static Export for CI/CD & SDK Generation

If you need a physical `openapi.json` file for client code generators (such as OpenAPI TypeScript, Orval, or Swagger CLI):

```typescript
import { generateOpenApiSpec } from "@honocube/api";
import { postsResource, usersResource } from "./resources";
import fs from "node:fs";

const spec = generateOpenApiSpec({
  posts: postsResource,
  users: usersResource,
}, {
  title: "My Application API",
  version: "1.0.0",
});

fs.writeFileSync("openapi.json", JSON.stringify(spec, null, 2));
console.log("Successfully exported openapi.json");
```
