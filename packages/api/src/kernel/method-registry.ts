/**
 * Method registry — the single source of truth for a resource's API surface
 * (issue #382).
 *
 * Every operation a resource can expose is declared exactly once here with
 * its route, HTTP verb, and gating. Mounted routes (`kernel/resource.ts`),
 * permission/role/authorize action names (`types.ts`, `policy/`), OpenAPI
 * paths (`utils/openapi.ts`), and the typed `ResourceSchema` operations are
 * all derived from — or contract-tested against — this registry, so an
 * operation cannot exist without being permission-able, documented, and
 * typed.
 *
 * Gating kinds:
 * - `default`     — mounted unless `methods` is given without it.
 * - `opt-in`      — mounted only when listed in `methods`.
 * - `alias`       — documented exception that rides along with another
 *                   method (PUT with update, /stats with aggregate). Both
 *                   aliases are slated for removal in later PRs; until then
 *                   they are registered here so the surface stays honest.
 * - `conditional` — mounted by config/global state, not by `methods`
 *                   (realtime events, sync-downstream, slug routes). Their
 *                   gating design is a pending decision; they are registered
 *                   as conditional/internal so the contract test can account
 *                   for them instead of pretending they do not exist.
 */

export type ResourceMethodGating = "default" | "opt-in" | "alias" | "conditional";

export interface ResourceMethodDefinition {
  /** Method name as used in `methods`, `roles`, `permissions`, `authorize`. */
  name: string;
  /** HTTP verb of the mounted route. */
  httpMethod: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Hono route path relative to the resource root. */
  path: string;
  gating: ResourceMethodGating;
  /** For `alias` entries: the method whose enablement mounts this route. */
  aliasOf?: string;
  /** Config key that must also be present for the route to mount. */
  requiresConfig?: "import";
  /** Short human summary used by OpenAPI generation. */
  summary: string;
}

export const RESOURCE_METHOD_REGISTRY = [
  { name: "list", httpMethod: "GET", path: "/", gating: "default", summary: "List records" },
  { name: "detail", httpMethod: "GET", path: "/:id", gating: "default", summary: "Get record by ID" },
  { name: "create", httpMethod: "POST", path: "/", gating: "default", summary: "Create record" },
  { name: "update", httpMethod: "PATCH", path: "/:id", gating: "default", summary: "Update record" },
  // Documented exception: PUT is a partial-update alias of PATCH today.
  // Registered so the mounted surface is honest; removal is a later PR.
  { name: "update-put", httpMethod: "PUT", path: "/:id", gating: "alias", aliasOf: "update", summary: "Update record (PUT alias of PATCH)" },
  { name: "delete", httpMethod: "DELETE", path: "/:id", gating: "default", summary: "Delete record" },
  { name: "batch-update", httpMethod: "PATCH", path: "/batch-update", gating: "opt-in", summary: "Batch update records" },
  { name: "batch-delete", httpMethod: "POST", path: "/batch-delete", gating: "opt-in", summary: "Batch delete records" },
  // Toggle is explicit opt-in until its removal PR lands; it no longer
  // auto-mounts with update/batch-update.
  { name: "toggle", httpMethod: "POST", path: "/:id/toggle/:field", gating: "opt-in", summary: "Toggle a boolean field" },
  { name: "batch-toggle", httpMethod: "POST", path: "/batch-toggle", gating: "opt-in", summary: "Batch toggle a boolean field" },
  { name: "aggregate", httpMethod: "GET", path: "/aggregate", gating: "opt-in", summary: "Query aggregations" },
  // Documented exception: /stats is a duplicate alias of /aggregate.
  // Registered so the mounted surface is honest; removal is a later PR.
  { name: "stats", httpMethod: "GET", path: "/stats", gating: "alias", aliasOf: "aggregate", summary: "Query aggregations (/stats alias of /aggregate)" },
  { name: "import-preview", httpMethod: "POST", path: "/import/preview", gating: "opt-in", requiresConfig: "import", summary: "Preview import rows" },
  { name: "import-execute", httpMethod: "POST", path: "/import/execute", gating: "opt-in", requiresConfig: "import", summary: "Execute import rows" },
  { name: "import-template", httpMethod: "GET", path: "/import/template", gating: "opt-in", requiresConfig: "import", summary: "Download import template" },
  // Conditional/internal: gating design pending (SSE consolidation, slug
  // redesign, sync-downstream opt-in). Registered for contract honesty;
  // these names are NOT accepted in `methods`.
  { name: "events", httpMethod: "GET", path: "/events", gating: "conditional", summary: "Realtime event stream (SSE)" },
  { name: "sync-downstream", httpMethod: "POST", path: "/sync-downstream", gating: "conditional", summary: "Sync master data downstream" },
  { name: "slug", httpMethod: "GET", path: "/:slugField/:value", gating: "conditional", summary: "Get record by slug field" },
] as const satisfies readonly ResourceMethodDefinition[];

export type ResourceMethodDefinitionEntry = (typeof RESOURCE_METHOD_REGISTRY)[number];

/** Names a developer may list in `methods` (default + opt-in operations). */
export type ResourceMethodName = Extract<
  ResourceMethodDefinitionEntry,
  { gating: "default" | "opt-in" }
>["name"];

/** Every registered operation name, including aliases and conditional routes. */
export type ResourceOperationName = ResourceMethodDefinitionEntry["name"];

export const DEFAULT_RESOURCE_METHODS: readonly ResourceMethodName[] =
  RESOURCE_METHOD_REGISTRY.filter((m) => m.gating === "default").map(
    (m) => m.name as ResourceMethodName
  );

const SELECTABLE = new Set<string>(
  RESOURCE_METHOD_REGISTRY.filter(
    (m) => m.gating === "default" || m.gating === "opt-in"
  ).map((m) => m.name)
);

/**
 * Resolves the enabled method set for a resource. Unknown names fail fast:
 * silently ignoring a typo'd method would mount a different surface than the
 * developer declared.
 */
export function resolveResourceMethods(
  methods?: readonly string[]
): Set<ResourceMethodName> {
  if (methods === undefined) return new Set(DEFAULT_RESOURCE_METHODS);
  const unknown = methods.filter((m) => !SELECTABLE.has(m));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown resource method(s): ${unknown.join(", ")}. ` +
        `Valid methods: ${[...SELECTABLE].join(", ")}.`
    );
  }
  return new Set(methods as ResourceMethodName[]);
}

export function getMethodDefinition(
  name: ResourceOperationName
): ResourceMethodDefinitionEntry {
  const def = RESOURCE_METHOD_REGISTRY.find((m) => m.name === name);
  if (!def) throw new Error(`Unknown resource operation: ${name}`);
  return def;
}

/**
 * Operations (registry entries) enabled for a resource: selected methods
 * plus aliases riding along with them. Conditional routes are excluded —
 * their mounting depends on config/global state, not `methods`.
 */
export function enabledOperations(
  methods: ReadonlySet<ResourceMethodName>,
  config?: { import?: unknown; aggregate?: unknown }
): ResourceMethodDefinitionEntry[] {
  return RESOURCE_METHOD_REGISTRY.filter((entry) => {
    const def = entry as ResourceMethodDefinition;
    if (def.gating === "conditional") return false;
    const owner = def.gating === "alias" ? def.aliasOf! : def.name;
    if (!methods.has(owner as ResourceMethodName)) return false;
    if (def.requiresConfig === "import" && !config?.import) return false;
    // Explicit aggregate disable wins over method selection.
    if (
      def.name === "aggregate" || def.name === "stats"
    ) {
      const agg = config?.aggregate as { enabled?: boolean } | boolean | undefined;
      if (typeof agg === "object" && agg !== null && agg.enabled === false) return false;
    }
    return true;
  });
}

/** OpenAPI path for a registry entry, relative to the resource base path. */
export function openApiPathFor(def: ResourceMethodDefinition): string {
  return def.path.replace(/:([A-Za-z]+)/g, "{$1}");
}
