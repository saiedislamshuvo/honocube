import type {
  Collection,
  CollectionPermissions,
  ResourceMethod,
} from "../types/collection.js";

/**
 * Frontend/backend contract helpers.
 *
 * The frontend config is its own declaration, separate from the backend
 * resource definition. Importing the backend definition is optional
 * (`defineCollection({ resource })` derives these values); a hand-written
 * collection declares the same facts itself and may customize them. These
 * helpers are the one place that interprets the mirrored facts — endpoint
 * resolution, opt-in methods, permission visibility, and which fields the
 * kernel owns — so views and hooks cannot drift apart.
 */

/** Methods the backend mounts unless `methods` says otherwise. */
export const DEFAULT_METHODS: readonly ResourceMethod[] = [
  "list",
  "detail",
  "create",
  "update",
  "delete",
];

/** Methods that exist only when the backend resource opts in. */
export const OPT_IN_METHODS: readonly ResourceMethod[] = [
  "transition",
  "batch-create",
  "batch-update",
  "batch-delete",
  "batch-transition",
  "aggregate",
  "import",
  "restore",
  "sync-downstream",
];

// `workflow` is narrowed to the one fact these helpers read: the full
// WorkflowConfig<TRecord> is invariant in the record type, so picking
// it from Collection<any> would reject every concretely-typed
// collection at the writePayload/systemFieldsOf call site.
type CollectionLike = Pick<
  Collection<any>,
  "name" | "endpoint" | "methods" | "permissions" | "metadata" | "systemFields" | "tenantField" | "fields" | "identifier" | "versionControl"
> & { workflow?: { field?: string } };

/**
 * The one endpoint rule: an explicit endpoint wins (resources live in
 * routes — the mount path is the developer's choice, not derived from the
 * resource name); otherwise `/api/<name>`, matching the documented mount.
 */
export function collectionEndpoint(
  collection: Pick<Collection<any>, "name" | "endpoint">
): string {
  const endpoint = collection.endpoint || `/api/${collection.name}`;
  return endpoint.replace(/\/+$/, "");
}

/**
 * Whether the backend mounts this method for the collection. With no
 * `methods` mirror declared, only default methods are assumed — opt-in
 * operations are never offered on a guess.
 */
export function hasMethod(
  collection: Pick<Collection<any>, "methods">,
  method: ResourceMethod
): boolean {
  if (!collection.methods) return DEFAULT_METHODS.includes(method);
  return collection.methods.includes(method);
}

/**
 * Whether the UI may offer this method: mounted on the backend AND, when
 * a permissions config is present, explicitly granted. A present
 * permissions config default-hides everything it does not grant; with no
 * config, mounted methods are offered and the server authorizes.
 */
export function canUseMethod(
  collection: Pick<Collection<any>, "methods" | "permissions">,
  method: ResourceMethod
): boolean {
  if (!hasMethod(collection, method)) return false;
  const permissions: CollectionPermissions | undefined = collection.permissions;
  if (permissions === undefined) return true;
  return permissions[method] === true;
}

function fieldConfigOf(raw: unknown): Record<string, any> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const field = raw as Record<string, any>;
  if (typeof field.build === "function") return field.build();
  if (typeof field.toConfig === "function") return field.toConfig();
  return field;
}

/**
 * Fields the kernel owns and the client must never write: explicitly
 * declared `systemFields`, the tenant field, the workflow status field
 * (transitions only), the naming-series field, computed/series fields,
 * and fields declared read-only. The OCC version field is excluded: on
 * update it is the expected-version input, not a written value.
 */
export function systemFieldsOf(collection: CollectionLike): Set<string> {
  const fields = new Set<string>(collection.systemFields ?? []);
  if (collection.tenantField) fields.add(collection.tenantField);
  if (collection.workflow) fields.add(collection.workflow.field || "status");
  const series = (collection.identifier as any)?.series;
  if (typeof series === "string" && series) fields.add(series);
  for (const [key, raw] of Object.entries(collection.fields ?? {})) {
    const field = fieldConfigOf(raw);
    if (!field) continue;
    if (field.type === "computed" || field.type === "series" || field.readOnly) {
      // Metadata values are client-writable through the nested object.
      if (field.metadata?.isMetadataField) continue;
      fields.add(key);
    }
  }
  const versionField =
    typeof collection.versionControl === "object"
      ? collection.versionControl?.field || "version"
      : collection.versionControl
        ? "version"
        : undefined;
  if (versionField) fields.delete(versionField);
  return fields;
}

export interface WritePayloadOptions {
  /** "create" also strips `id` and `allowedActions`; update strips both too. */
  mode?: "create" | "update";
  /** Expected OCC version to carry on update (checked, never written). */
  expectedVersion?: string | number;
}

/**
 * Builds the payload actually sent for a create/update: kernel-managed
 * fields, `id`, and server-only detail extras (`allowedActions`) are
 * removed; metadata field values move into the nested `metadata` object
 * when the collection mirrors `metadata: true`, and a stray `metadata`
 * object is dropped when it does not (the backend only accepts it on
 * metadata-enabled resources).
 */
export function writePayload<T extends Record<string, any>>(
  collection: CollectionLike,
  data: T,
  options: WritePayloadOptions = {}
): Record<string, any> {
  const system = systemFieldsOf(collection);
  const out: Record<string, any> = {};
  const metadataValues: Record<string, any> = {};
  const nested =
    data?.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
      ? data.metadata
      : undefined;

  for (const [key, value] of Object.entries(data ?? {})) {
    if (key === "allowedActions" || key === "metadata") continue;
    // A client-supplied id is a create input; on update the id in the
    // path is authoritative and a payload id is never written.
    if (key === "id" && options.mode === "update") continue;
    const field = fieldConfigOf((collection.fields as any)?.[key]);
    if (field?.metadata?.isMetadataField) {
      if (collection.metadata && value !== undefined) metadataValues[key] = value;
      continue;
    }
    if (system.has(key)) continue;
    // Child-collection rows get the same treatment against the child
    // collection's contract (computed/system fields are display-only).
    if (field?.type === "collection" && field.collection && Array.isArray(value)) {
      const child = field.collection;
      const childLike = {
        name: child.name ?? key,
        endpoint: child.endpoint,
        methods: child.methods,
        permissions: child.permissions,
        metadata: child.metadata,
        systemFields: child.systemFields,
        tenantField: child.tenantField,
        workflow: child.workflow,
        fields: child.fields ?? {},
        identifier: child.identifier,
        versionControl: child.versionControl,
      };
      out[key] = value.map((row: any) =>
        row && typeof row === "object" ? writePayload(childLike as any, row, options) : row
      );
      continue;
    }
    out[key] = value;
  }

  if (collection.metadata) {
    const merged = { ...(nested ?? {}), ...metadataValues };
    if (Object.keys(merged).length > 0) out.metadata = merged;
  }

  if (options.mode === "update" && options.expectedVersion !== undefined) {
    const versionField =
      typeof collection.versionControl === "object"
        ? collection.versionControl?.field || "version"
        : "version";
    if (out[versionField] === undefined) out[versionField] = options.expectedVersion;
  }

  return out;
}
