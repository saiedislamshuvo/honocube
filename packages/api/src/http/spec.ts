import type { Hono } from "hono";
import { RESOURCE_CONFIG } from "../config/factory.js";
import { resolveResourceMethods, enabledOperations, openApiPathFor } from "../kernel/method-registry.js";

export interface OpenApiSpecOptions {
  title?: string;
  version?: string;
  description?: string;
  include?: string[];
}

const capitalize = (str: string) => str.charAt(0).toUpperCase() + str.slice(1);
const singularize = (str: string) => (str.endsWith("s") ? str.slice(0, -1) : str);

/**
 * Extracts JSON Schema properties from a Drizzle table definition.
 */
export function extractTableSchema(table: any): Record<string, any> {
  const properties: Record<string, any> = {};
  const required: string[] = [];

  if (!table || typeof table !== "object") {
    return { type: "object", properties: { id: { type: "integer" } } };
  }

  for (const [key, col] of Object.entries(table)) {
    if (key.startsWith("_")) continue;
    if (col && typeof col === "object" && ("dataType" in col || "columnType" in col || "name" in col)) {
      const colName = (col as any).name || key;
      const dataType = String((col as any).dataType || (col as any).columnType || "").toLowerCase();
      let propType = "string";
      let format: string | undefined;

      if (dataType.includes("int") || dataType.includes("serial") || dataType === "number") {
        propType = "integer";
      } else if (
        dataType.includes("real") ||
        dataType.includes("float") ||
        dataType.includes("double") ||
        dataType.includes("numeric")
      ) {
        propType = "number";
      } else if (dataType.includes("bool")) {
        propType = "boolean";
      } else if (dataType.includes("date") || dataType.includes("time")) {
        propType = "string";
        format = "date-time";
      } else if (dataType.includes("json")) {
        propType = "object";
      }

      properties[colName] = {
        type: propType,
        ...(format ? { format } : {}),
      };

      if ((col as any).notNull && !(col as any).hasDefault && !(col as any).isPrimaryKey) {
        required.push(colName);
      }
    }
  }

  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
  };
}

/**
 * Extracts JSON Schema from a validator (Zod or Standard Schema), falling back to table schema.
 */
export function extractValidatorSchema(validator: any, fallbackTable: any): Record<string, any> {
  if (validator && typeof validator.toJSONSchema === "function") {
    try {
      const res = validator.toJSONSchema();
      // Remove $schema keyword if present for OpenAPI compatibility
      const { $schema: _schema, ...clean } = res;
      return clean;
    } catch {
      // fallback
    }
  }

  return extractTableSchema(fallbackTable);
}

const escapeHtml = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * Renders the docs page. Default is fully self-contained (true-gaps
 * v3): a small built-in viewer fetches the spec from the same origin
 * and lists every operation — no CDN, no external request, works
 * offline and under a strict CSP. Pass `scriptUrl` (docs config) to
 * opt into the Scalar renderer from a script you self-host.
 */
export function renderDocsHtml(
  specUrl: string,
  title = "API Documentation",
  scriptUrl?: string
): string {
  const safeTitle = escapeHtml(title);
  const safeSpecUrl = escapeHtml(specUrl);
  if (scriptUrl) {
    return `<!doctype html>
<html>
  <head>
    <title>${safeTitle}</title>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>body { margin: 0; padding: 0; }</style>
  </head>
  <body>
    <script id="api-reference" data-url="${safeSpecUrl}"></script>
    <script src="${escapeHtml(scriptUrl)}"></script>
  </body>
</html>`;
  }
  return `<!doctype html>
<html>
  <head>
    <title>${safeTitle}</title>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body { font-family: system-ui, sans-serif; margin: 2rem; color: #111; }
      h1 { font-size: 1.4rem; } .op { margin: .35rem 0; font-family: ui-monospace, monospace; }
      .m { display: inline-block; min-width: 4.5rem; font-weight: 700; }
      .sum { color: #555; font-family: system-ui, sans-serif; }
    </style>
  </head>
  <body>
    <h1>${safeTitle}</h1>
    <p>OpenAPI spec: <a href="${safeSpecUrl}">${safeSpecUrl}</a></p>
    <div id="ops">Loading…</div>
    <script id="api-reference" data-url="${safeSpecUrl}"></script>
    <script>
      fetch(${JSON.stringify(specUrl)}).then(function (r) { return r.json(); }).then(function (spec) {
        var el = document.getElementById("ops"); el.textContent = "";
        Object.keys(spec.paths || {}).sort().forEach(function (path) {
          Object.keys(spec.paths[path]).forEach(function (method) {
            var op = spec.paths[path][method] || {};
            var row = document.createElement("div"); row.className = "op";
            var m = document.createElement("span"); m.className = "m";
            m.textContent = method.toUpperCase();
            row.appendChild(m);
            row.appendChild(document.createTextNode(path + " "));
            if (op.summary) {
              var sum = document.createElement("span"); sum.className = "sum";
              sum.textContent = op.summary; row.appendChild(sum);
            }
            el.appendChild(row);
          });
        });
        if (!el.childNodes.length) el.textContent = "No operations in spec.";
      }).catch(function (e) {
        document.getElementById("ops").textContent = "Failed to load spec: " + e.message;
      });
    </script>
  </body>
</html>`;
}


/**
 * Field names that must never appear in a published spec: `hidden` fields
 * plus FLAC-restricted fields (any read/write rule other than `true`).
 * Includes both the TypeScript key and the database column name, since
 * table schemas are keyed by column name and validator schemas by key.
 */
function restrictedFieldNames(config: any, mode: "read" | "write"): Set<string> {
  const names = new Set<string>();
  const add = (field: string) => {
    names.add(field);
    const col = config?.table?.[field];
    if (col && typeof col === "object" && col.name) names.add(String(col.name));
  };
  for (const field of (config?.hidden ?? []) as string[]) add(String(field));
  // writeOnly appears in write schemas, never in read schemas.
  if (mode === "read") {
    for (const field of (config?.writeOnly ?? []) as string[]) add(String(field));
  }
  for (const [field, rule] of Object.entries((config?.fields ?? {}) as Record<string, any>)) {
    const value = rule?.[mode];
    if (value !== undefined && value !== true) add(field);
  }
  return names;
}

function stripRestrictedFields(schema: Record<string, any>, restricted: Set<string>): Record<string, any> {
  if (!schema || typeof schema !== "object" || restricted.size === 0) return schema;
  const out: Record<string, any> = { ...schema };
  if (out.properties && typeof out.properties === "object") {
    out.properties = Object.fromEntries(
      Object.entries(out.properties).filter(([key]) => !restricted.has(key))
    );
  }
  if (Array.isArray(out.required)) {
    out.required = out.required.filter((key: string) => !restricted.has(key));
    if (out.required.length === 0) delete out.required;
  }
  return out;
}

/**
 * Generates an OpenAPI 3.1.0 specification object from defined HonoCube resources.
 */
export function generateOpenApiSpec(
  resources: Record<string, Hono<any>>,
  options: OpenApiSpecOptions = {}
): Record<string, any> {
  const title = options.title || "HonoCube API";
  const version = options.version || "2.0.2";
  const description = options.description || "Generated by Honocube";

  const paths: Record<string, any> = {};
  const schemas: Record<string, any> = {
    ErrorEnvelope: {
      type: "object",
      properties: {
        success: { type: "boolean", example: false },
        error: {
          type: "object",
          properties: {
            code: { type: "string", example: "BAD_REQUEST" },
            message: { type: "string", example: "Invalid request" },
            details: { type: "object" },
          },
          required: ["code", "message"],
        },
      },
      required: ["success", "error"],
    },
    PaginationMeta: {
      type: "object",
      properties: {
        total: { type: "integer", example: 100, description: "Full match count. Omitted when the count is opted out (pagination.total: \"never\" or ?total=false)." },
        limit: { type: "integer", example: 20 },
        page: { type: "integer", example: 1 },
        totalPages: { type: "integer", example: 5, description: "Omitted together with total when the count is opted out." },
        nextCursor: { type: "string", nullable: true },
        prevCursor: { type: "string", nullable: true },
        hasNext: { type: "boolean", example: true },
        hasPrev: { type: "boolean", example: false },
      },
      required: ["limit"],
    },
  };

  for (const [resourcePath, resourceApp] of Object.entries(resources)) {
    if (options.include && !options.include.includes(resourcePath)) {
      continue;
    }

    const config = (resourceApp as any)[RESOURCE_CONFIG] || (resourceApp as any)["_honocube_config"];
    const resourceName = config?.name || resourcePath;
    const tag = resourceName;
    const modelName = capitalize(singularize(resourceName));
    const basePath = `/${resourcePath.replace(/^\/+/, "")}`;

    const readRestricted = restrictedFieldNames(config, "read");
    const writeRestricted = restrictedFieldNames(config, "write");
    const tableSchema = stripRestrictedFields(extractTableSchema(config?.table), readRestricted);
    schemas[modelName] = tableSchema;

    // Resolve validator schemas for Create and Update
    let createSchema = tableSchema;
    let updateSchema = tableSchema;

    if (config?.validator) {
      if (typeof config.validator === "object" && "create" in config.validator) {
        createSchema = extractValidatorSchema(config.validator.create, config?.table);
        updateSchema = extractValidatorSchema(config.validator.update, config?.table);
      } else if (Array.isArray(config.validator)) {
        createSchema = extractValidatorSchema(config.validator[0], config?.table);
        updateSchema = extractValidatorSchema(config.validator[1] || config.validator[0], config?.table);
      } else {
        createSchema = extractValidatorSchema(config.validator, config?.table);
        updateSchema = createSchema;
      }
    }

    schemas[`${modelName}Create`] = stripRestrictedFields(createSchema, writeRestricted);
    schemas[`${modelName}Update`] = stripRestrictedFields(updateSchema, writeRestricted);

    // Registry is the source of truth (issue #382): default is exactly the
    // default method set; nothing is advertised that is not mounted.
    const allowedMethods = resolveResourceMethods(config?.methods);

    const hasIdempotency = Boolean(config?.idempotency);
    const hasRateLimit = Boolean(config?.rateLimit);

    // Common response headers
    const rateLimitHeaders: Record<string, any> = hasRateLimit
      ? {
          "RateLimit-Limit": { schema: { type: "integer" }, description: "Quota limit per window" },
          "RateLimit-Remaining": { schema: { type: "integer" }, description: "Remaining quota in window" },
          "RateLimit-Reset": { schema: { type: "integer" }, description: "Seconds until window resets" },
        }
      : {};

    const idempotencyHeaderParam = hasIdempotency
      ? [
          {
            name: "Idempotency-Key",
            in: "header",
            required: false,
            schema: { type: "string" },
            description: "Unique idempotency key for safely retrying mutations",
          },
        ]
      : [];

    // 1. GET /resource (list)
    if (allowedMethods.has("list")) {
      const queryParams: any[] = [
        { name: "limit", in: "query", schema: { type: "integer" }, description: "Number of records to return" },
        { name: "sort", in: "query", schema: { type: "string" }, description: "Sort column name" },
        { name: "order", in: "query", schema: { type: "string", enum: ["asc", "desc"] }, description: "Sort direction" },
      ];

      const paginationType = config?.pagination?.type ?? "both";
      if (config?.pagination?.total !== "never") {
        queryParams.push({ name: "total", in: "query", schema: { type: "string", enum: ["true", "false"] }, description: "Set to 'false' to skip the COUNT query: meta omits total/totalPages and hasNext is proved by fetching one extra row" });
      }
      if (paginationType !== "cursor") {
        queryParams.push({ name: "page", in: "query", schema: { type: "integer" }, description: "Page number for offset pagination" });
      }
      if (paginationType !== "offset") {
        queryParams.push(
          { name: "cursor", in: "query", schema: { type: "string" }, description: "Opaque cursor for keyset pagination" },
          { name: "after", in: "query", schema: { type: "string" }, description: "Cursor after which to seek" },
          { name: "before", in: "query", schema: { type: "string" }, description: "Cursor before which to seek backwards" },
          { name: "direction", in: "query", schema: { type: "string", enum: ["next", "prev"] }, description: "Seek direction" }
        );
      }

      const publicSearchFields = ((config?.search?.fields ?? []) as string[]).filter(
        (f) => !readRestricted.has(f)
      );
      if (publicSearchFields.length > 0) {
        queryParams.push({
          name: "q",
          in: "query",
          schema: { type: "string" },
          description: `Full-text search query across: ${publicSearchFields.join(", ")}`,
        });
      }

      if (config?.filter?.allow && config.filter.allow.length > 0) {
        for (const filterCol of config.filter.allow) {
          if (readRestricted.has(String(filterCol))) continue;
          queryParams.push({
            name: String(filterCol),
            in: "query",
            schema: { type: "string" },
            description: `Filter by ${String(filterCol)}`,
          });
        }
      }

      paths[basePath] = paths[basePath] || {};
      paths[basePath].get = {
        summary: `List ${resourceName}`,
        tags: [tag],
        parameters: queryParams,
        responses: {
          200: {
            description: `Paginated list of ${resourceName}`,
            headers: rateLimitHeaders,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    data: { type: "array", items: { $ref: `#/components/schemas/${modelName}` } },
                    meta: { $ref: "#/components/schemas/PaginationMeta" },
                  },
                  required: ["success", "data", "meta"],
                },
              },
            },
          },
          400: { description: "Bad request", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
          ...(hasRateLimit ? { 429: { description: "Rate limit exceeded", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } } } : {}),
        },
      };
    }

    // 2. POST /resource (create)
    if (allowedMethods.has("create")) {
      paths[basePath] = paths[basePath] || {};
      paths[basePath].post = {
        summary: `Create ${singularize(resourceName)}`,
        tags: [tag],
        parameters: idempotencyHeaderParam,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: `#/components/schemas/${modelName}Create` },
            },
          },
        },
        responses: {
          201: {
            description: "Resource created successfully",
            headers: {
              ...rateLimitHeaders,
              ...(hasIdempotency ? { "Idempotent-Replayed": { schema: { type: "string" }, description: "Present if replayed from cache" } } : {}),
            },
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    data: { $ref: `#/components/schemas/${modelName}` },
                  },
                  required: ["success", "data"],
                },
              },
            },
          },
          400: { description: "Validation error", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
          ...(hasIdempotency ? {
            409: { description: "Concurrent request in-flight lock", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
            422: { description: "Idempotency key payload mismatch", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
          } : {}),
          ...(hasRateLimit ? { 429: { description: "Rate limit exceeded", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } } } : {}),
        },
      };
    }

    // 3. GET /resource/{id} (detail)
    if (allowedMethods.has("detail")) {
      const itemPath = `${basePath}/{id}`;
      paths[itemPath] = paths[itemPath] || {};
      paths[itemPath].get = {
        summary: `Get ${singularize(resourceName)} by ID or slug`,
        tags: [tag],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" }, description: "Primary key ID or unique slug" },
        ],
        responses: {
          200: {
            description: `Detail of ${singularize(resourceName)}`,
            headers: rateLimitHeaders,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    data: { $ref: `#/components/schemas/${modelName}` },
                  },
                  required: ["success", "data"],
                },
              },
            },
          },
          404: { description: "Not found", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
        },
      };
    }

    // 4. PATCH /resource/{id} (update)
    if (allowedMethods.has("update")) {
      const itemPath = `${basePath}/{id}`;
      paths[itemPath] = paths[itemPath] || {};
      paths[itemPath].patch = {
        summary: `Update ${singularize(resourceName)}`,
        tags: [tag],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" }, description: "Primary key ID" },
          ...idempotencyHeaderParam,
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { $ref: `#/components/schemas/${modelName}Update` },
            },
          },
        },
        responses: {
          200: {
            description: "Resource updated successfully",
            headers: rateLimitHeaders,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    data: { $ref: `#/components/schemas/${modelName}` },
                  },
                  required: ["success", "data"],
                },
              },
            },
          },
          400: { description: "Validation error", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
          404: { description: "Not found", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
        },
      };
    }

    // 5. DELETE /resource/{id} (delete)
    if (allowedMethods.has("delete")) {
      const itemPath = `${basePath}/{id}`;
      paths[itemPath] = paths[itemPath] || {};
      paths[itemPath].delete = {
        summary: `Delete ${singularize(resourceName)}`,
        tags: [tag],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" }, description: "Primary key ID" },
          ...idempotencyHeaderParam,
        ],
        responses: {
          200: {
            description: "Resource deleted successfully",
            headers: rateLimitHeaders,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                  },
                  required: ["success"],
                },
              },
            },
          },
          404: { description: "Not found", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
        },
      };
    }

    // 6. GET /resource/aggregate (analytics query)
    if (enabledOperations(allowedMethods, config).some((op) => op.name === "aggregate")) {
      const aggPath = `${basePath}/aggregate`;
      paths[aggPath] = paths[aggPath] || {};
      paths[aggPath].get = {
        summary: `Query aggregations and analytics for ${resourceName}`,
        tags: [tag],
        parameters: [
          { name: "metrics", in: "query", schema: { type: "string" }, description: "Comma-separated metrics: count, sum:price, avg:total" },
          { name: "groupBy", in: "query", schema: { type: "string" }, description: "Comma-separated group-by columns" },
          { name: "dateInterval", in: "query", schema: { type: "string", enum: ["day", "week", "month", "year"] }, description: "Date bucketing interval" },
          { name: "dateColumn", in: "query", schema: { type: "string" }, description: "Date column used for date histogram" },
        ],
        responses: {
          200: {
            description: "Analytics aggregation results",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    data: { type: "array", items: { type: "object" } },
                  },
                  required: ["success", "data"],
                },
              },
            },
          },
        },
      };
    }

    // 7. PATCH /resource/batch-update
    if (allowedMethods.has("batch-update")) {
      const batchPath = `${basePath}/batch-update`;
      paths[batchPath] = paths[batchPath] || {};
      paths[batchPath].patch = {
        summary: `Batch update multiple ${resourceName}`,
        tags: [tag],
        parameters: idempotencyHeaderParam,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                anyOf: [
                  {
                    type: "object",
                    properties: {
                      ids: { type: "array", items: { type: "string" } },
                      data: { $ref: `#/components/schemas/${modelName}Update` },
                    },
                    required: ["ids", "data"],
                  },
                  {
                    type: "object",
                    properties: {
                      items: {
                        type: "array",
                        items: {
                          type: "object",
                          properties: {
                            id: { type: "string" },
                            data: { $ref: `#/components/schemas/${modelName}Update` },
                          },
                          required: ["id", "data"],
                        },
                      },
                    },
                    required: ["items"],
                  },
                ],
              },
            },
          },
        },
        responses: {
          200: {
            description: "Batch update results",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    data: { type: "array", items: { $ref: `#/components/schemas/${modelName}` } },
                  },
                  required: ["success", "data"],
                },
              },
            },
          },
        },
      };
    }

    // 8. POST /resource/batch-delete
    if (allowedMethods.has("batch-delete")) {
      const batchDelPath = `${basePath}/batch-delete`;
      paths[batchDelPath] = paths[batchDelPath] || {};
      paths[batchDelPath].post = {
        summary: `Batch delete multiple ${resourceName}`,
        tags: [tag],
        parameters: idempotencyHeaderParam,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  ids: { type: "array", items: { type: "string" } },
                },
                required: ["ids"],
              },
            },
          },
        },
        responses: {
          200: {
            description: "Batch delete result",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                  },
                  required: ["success"],
                },
              },
            },
          },
        },
      };
    }
    // 9. POST /resource/{id}/transition (workflow action)
    if (enabledOperations(allowedMethods, config).some((op) => op.name === "transition")) {
      const tPath = `${basePath}/{id}/transition`;
      paths[tPath] = paths[tPath] || {};
      paths[tPath].post = {
        summary: `Execute workflow transition on ${singularize(resourceName)}`,
        tags: [tag],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" }, description: "Primary key ID" },
          ...idempotencyHeaderParam,
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  action: { type: "string", description: "Named workflow action" },
                  reason: { type: "string" },
                  expectedState: { type: "string", description: "Compare-and-swap guard: 409 if state differs" },
                  expectedVersion: { type: "integer" },
                },
                required: ["action"],
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          200: { description: "Transition applied", content: { "application/json": { schema: { type: "object", properties: { success: { type: "boolean", example: true }, data: { $ref: `#/components/schemas/${modelName}` } } } } } },
          400: { description: "Unknown action or missing reason" },
          403: { description: "Transition not permitted for caller" },
          409: { description: "State changed concurrently" },
        },
      };
    }

    // 10. POST /resource/batch-create
    if (allowedMethods.has("batch-create")) {
      const bcPath = `${basePath}/batch-create`;
      paths[bcPath] = paths[bcPath] || {};
      paths[bcPath].post = {
        summary: `Batch create multiple ${resourceName} (atomic)`,
        tags: [tag],
        parameters: idempotencyHeaderParam,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  items: { type: "array", items: { $ref: `#/components/schemas/${modelName}Create` } },
                },
                required: ["items"],
              },
            },
          },
        },
        responses: {
          201: { description: "Records created", content: { "application/json": { schema: { type: "object", properties: { success: { type: "boolean", example: true }, created: { type: "integer" }, data: { type: "array", items: { $ref: `#/components/schemas/${modelName}` } } } } } } },
          400: { description: "Validation error or batch too large" },
        },
      };
    }

    // 11. POST /resource/batch-transition
    if (enabledOperations(allowedMethods, config).some((op) => op.name === "batch-transition")) {
      const btPath = `${basePath}/batch-transition`;
      paths[btPath] = paths[btPath] || {};
      paths[btPath].post = {
        summary: `Batch workflow transition on multiple ${resourceName} (atomic)`,
        tags: [tag],
        parameters: idempotencyHeaderParam,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  ids: { type: "array", items: { type: "string" } },
                  action: { type: "string" },
                  reason: { type: "string" },
                },
                required: ["ids", "action"],
              },
            },
          },
        },
        responses: {
          200: { description: "Transitions applied", content: { "application/json": { schema: { type: "object", properties: { success: { type: "boolean", example: true }, transitioned: { type: "integer" }, data: { type: "array", items: { $ref: `#/components/schemas/${modelName}` } } } } } } },
          400: { description: "Unknown action, missing reason, or batch too large" },
          409: { description: "A record is not in a state allowing this action" },
        },
      };
    }

    // 12. POST /resource/import (single route; dryRun previews)
    if (enabledOperations(allowedMethods, config).some((op) => op.name === "import")) {
      const iPath = `${basePath}/import`;
      paths[iPath] = paths[iPath] || {};
      paths[iPath].post = {
        summary: `Import ${resourceName} rows (JSON; dryRun for preview)`,
        tags: [tag],
        parameters: idempotencyHeaderParam,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  rows: { type: "array", items: { type: "object" } },
                  dryRun: { type: "boolean", description: "Validate and report without writing" },
                  mode: { type: "string", enum: ["upsert", "create-only", "update-only"] },
                },
                required: ["rows"],
              },
            },
          },
        },
        responses: {
          200: { description: "Partial-success import report", content: { "application/json": { schema: { type: "object", properties: { success: { type: "boolean", example: true }, results: { type: "object", properties: { created: { type: "integer" }, updated: { type: "integer" }, unchanged: { type: "integer" }, errors: { type: "array", items: { type: "object" } } } } } } } } },
          400: { description: "Invalid payload, disallowed mode, or too many rows" },
        },
      };
    }

    // 13. POST /resource/{id}/restore (soft-delete lifecycle)
    if (enabledOperations(allowedMethods, config).some((op) => op.name === "restore")) {
      const rPath = `${basePath}/{id}/restore`;
      paths[rPath] = paths[rPath] || {};
      paths[rPath].post = {
        summary: `Restore soft-deleted ${singularize(resourceName)}`,
        tags: [tag],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" }, description: "Primary key ID" },
          ...idempotencyHeaderParam,
        ],
        responses: {
          200: { description: "Record restored", content: { "application/json": { schema: { type: "object", properties: { success: { type: "boolean", example: true }, data: { $ref: `#/components/schemas/${modelName}` } } } } } },
          404: { description: "No trashed record with this ID in scope" },
          409: { description: "Unique value reused by a live record, or concurrent restore" },
        },
      };
    }

    // 14. POST /resource/sync-downstream (opt-in cross-tenant sync)
    if (enabledOperations(allowedMethods, config).some((op) => op.name === "sync-downstream")) {
      const sPath = `${basePath}/sync-downstream`;
      paths[sPath] = paths[sPath] || {};
      paths[sPath].post = {
        summary: `Sync ${resourceName} master data to subsidiary tenants`,
        tags: [tag],
        parameters: idempotencyHeaderParam,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  targetTenantIds: {
                    type: "array",
                    items: { type: ["string", "integer"] },
                    description: "Subsidiary tenants to sync to (validated against the hierarchy resolver)",
                  },
                  recordIds: {
                    type: "array",
                    items: { type: ["string", "integer"] },
                    description: "Source records to sync; omitted syncs every source-tenant record",
                  },
                  strategy: { type: "string", enum: ["overwrite", "skip", "clone"], default: "overwrite" },
                  matchField: {
                    type: "string",
                    description: "Visible business column matching source to subsidiary rows",
                  },
                },
                required: ["targetTenantIds"],
                additionalProperties: false,
              },
            },
          },
        },
        responses: {
          200: {
            description: "Sync counts per strategy outcome",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    success: { type: "boolean", example: true },
                    total: { type: "integer" },
                    created: { type: "integer" },
                    updated: { type: "integer" },
                    skipped: { type: "integer" },
                    targetTenantIds: { type: "array", items: { type: ["string", "integer"] } },
                  },
                  required: ["success", "total", "created", "updated", "skipped", "targetTenantIds"],
                },
              },
            },
          },
          400: { description: "Invalid target list, strategy, or matchField" },
          403: { description: "Sync, create, or update access denied, or a target is not a subsidiary" },
        },
      };
    }

    // Remaining registry operations (aliases + opt-ins without a detailed
    // builder above) are generated from the registry so the spec can never
    // omit a mounted route or advertise an unmounted one (issue #382).
    const detailed = new Set(["list", "create", "detail", "update", "delete", "aggregate", "batch-update", "batch-delete", "transition", "batch-create", "batch-transition", "import", "restore", "sync-downstream"]);
    for (const op of enabledOperations(allowedMethods, config)) {
      if (detailed.has(op.name)) continue;
      const opPath = op.path === "/" ? basePath : `${basePath}${openApiPathFor(op)}`;
      paths[opPath] = paths[opPath] || {};
      const verb = op.httpMethod.toLowerCase();
      if (paths[opPath][verb]) continue;
      const pathParams = [...op.path.matchAll(/:([A-Za-z]+)/g)].map((m) => ({
        name: m[1], in: "path", required: true, schema: { type: "string" },
      }));
      paths[opPath][verb] = {
        summary: `${op.summary} — ${resourceName}`,
        tags: [tag],
        ...(pathParams.length ? { parameters: pathParams } : {}),
        ...(["POST", "PATCH", "PUT"].includes(op.httpMethod)
          ? { requestBody: { required: false, content: { "application/json": { schema: { type: "object" } } } } }
          : {}),
        responses: {
          200: {
            description: op.summary,
            content: { "application/json": { schema: { type: "object", properties: { success: { type: "boolean", example: true } } } } },
          },
        },
      };
    }
  }

  return {
    openapi: "3.1.0",
    info: {
      title,
      version,
      description,
    },
    paths,
    components: {
      schemas,
    },
  };
}
