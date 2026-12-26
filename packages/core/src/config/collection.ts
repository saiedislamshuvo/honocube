import type {
  AnyFieldDef,
  Collection,
  CollectionConfig,
  ResourceCollectionConfig,
  TableCollectionConfig,
  DefineCollectionInput,
} from "./collection-types.js";
import type { FieldConfig } from "../form/field-types.js";
import { toHumanLabel } from "../utils/format.js";
import {
  deriveContractFromResource,
  deriveFieldsFromDrizzleTable,
  deriveFieldsFromResource,
  derivePermissionsFromResource,
  getDrizzleTableName,
  isDrizzleTable,
  unwrapResourceConfig,
} from "./derivation.js";

/**
 * Overload 1: Standard collection definition with explicit fields and strict view key autocomplete.
 */
export function defineCollection<
  const TFields extends Record<string, AnyFieldDef<any>>
>(config: CollectionConfig<TFields>): Collection<TFields>;

/**
 * Overload 2: Derived collection from an API resource with optional overrides.
 */
export function defineCollection<
  const TFields extends Record<string, AnyFieldDef<any>> = Record<string, AnyFieldDef<any>>
>(config: ResourceCollectionConfig<TFields>): Collection<TFields>;

/**
 * Overload 3: Derived collection directly from a Drizzle table with optional overrides.
 */
export function defineCollection<
  const TFields extends Record<string, AnyFieldDef<any>> = Record<string, AnyFieldDef<any>>
>(config: TableCollectionConfig<TFields>): Collection<TFields>;

/**
 * Overload 4: Fallback union definition input.
 */
export function defineCollection<
  TFields extends Record<string, AnyFieldDef<any>> = Record<string, AnyFieldDef<any>>
>(config: DefineCollectionInput<TFields>): Collection<TFields>;

/**
 * Implementation of defineCollection.
 */
export function defineCollection(config: any): Collection<any> {
  if (!config || typeof config !== "object") {
    throw new Error("defineCollection: Configuration object is required.");
  }

  const anyConfig = config as any;
  let derivedFields: Record<string, FieldConfig<any>> | undefined = undefined;
  let defaultName: string | undefined = undefined;

  // 1. Derivation from API resource
  if (anyConfig.resource) {
    const resource = unwrapResourceConfig(anyConfig.resource);
    defaultName = resource.name || getDrizzleTableName(resource.table);
    derivedFields = deriveFieldsFromResource(resource, anyConfig.fields, anyConfig.actor);
  }
  // 2. Derivation from Drizzle table (drizzleTable or table when isDrizzleTable is true)
  else if (anyConfig.drizzleTable || (anyConfig.table && isDrizzleTable(anyConfig.table))) {
    const table = anyConfig.drizzleTable || anyConfig.table;
    defaultName = getDrizzleTableName(table);
    derivedFields = deriveFieldsFromDrizzleTable(table, anyConfig.fields);
  }
  // 3. Explicit fields provided
  else if (anyConfig.fields && typeof anyConfig.fields === "object") {
    derivedFields = { ...anyConfig.fields };
  }

  const name = anyConfig.name || defaultName;
  if (!name || typeof name !== "string" || name.trim() === "") {
    throw new Error(
      "defineCollection: Collection 'name' is required (or provide a 'resource' with a valid name)."
    );
  }

  if (!derivedFields || Object.keys(derivedFields).length === 0) {
    throw new Error(
      `defineCollection('${name}'): 'fields' object is required (or provide a valid 'resource' or 'table').`
    );
  }

  // Normalize fields: unwrap builders and auto-infer labels from field keys when omitted on builders
  const normalizedFields: Record<string, any> = {};
  for (const [key, rawField] of Object.entries(derivedFields)) {
    if (!rawField || typeof rawField !== "object") continue;

    const isBuilder =
      Boolean((rawField as any)._isFieldBuilder) ||
      typeof (rawField as any).build === "function" ||
      typeof (rawField as any).toConfig === "function";

    const fieldConfig: any = isBuilder
      ? typeof (rawField as any).build === "function"
        ? (rawField as any).build()
        : (rawField as any).toConfig()
      : { ...(rawField as any) };

    // Auto-generate human-friendly label for builders if omitted
    if (
      isBuilder &&
      (!fieldConfig.label || (typeof fieldConfig.label === "string" && fieldConfig.label.trim() === ""))
    ) {
      if (fieldConfig.type === "relation") {
        if (key.endsWith("Id") && key.length > 2) {
          fieldConfig.label = toHumanLabel(key.slice(0, -2));
        } else if (key.endsWith("_id") && key.length > 3) {
          fieldConfig.label = toHumanLabel(key.slice(0, -3));
        } else {
          fieldConfig.label = toHumanLabel(key);
        }
      } else {
        fieldConfig.label = toHumanLabel(key);
      }
    }

    normalizedFields[key] = fieldConfig;
  }
  derivedFields = normalizedFields;

  const endpoint = anyConfig.endpoint || `/api/${name}`;
  const label = anyConfig.label || toHumanLabel(name);

  // Distinguish TableViewConfig from Drizzle table instance
  const derivedContractEarly = anyConfig.resource
    ? deriveContractFromResource(anyConfig.resource)
    : undefined;
  const rawTableViewConfig =
    anyConfig.table && !isDrizzleTable(anyConfig.table) ? anyConfig.table : undefined;
  const tableViewConfig =
    rawTableViewConfig || derivedContractEarly?.defaultSort
      ? {
          ...(rawTableViewConfig ?? {}),
          sort: rawTableViewConfig?.sort ?? derivedContractEarly?.defaultSort,
        }
      : undefined;

  const defaultView =
    anyConfig.defaultView || (tableViewConfig ? "table" : anyConfig.kanban ? "kanban" : "table");

  // Auto-detect identifier if not explicitly provided
  let identifier = anyConfig.identifier;
  if (!identifier && derivedFields.id) {
    const titleField = derivedFields.title
      ? "title"
      : derivedFields.name
      ? "name"
      : undefined;
    identifier = { field: "id", ...(titleField ? { titleField } : {}) };
  }

  // Optional backend-definition import: derive the contract facts
  // (methods, metadata, workflow, kernel fields); explicit frontend
  // config always wins — the two declarations stay separate.
  const derivedContract = derivedContractEarly;

  const versionControl =
    anyConfig.versionControl ?? derivedContract?.versionControl;

  const fieldKeys = Object.keys(derivedFields);

  // The actor is derivation input (session data), not collection state.
  const { actor: _actor, ...configRest } = anyConfig;
  const collection: Collection<any> = {
    ...configRest,
    name,
    endpoint,
    label,
    fields: derivedFields as any,
    table: tableViewConfig,
    defaultView,
    identifier,
    versionControl,
    methods: anyConfig.methods ?? derivedContract?.methods,
    // Grants data layer: an explicit permissions mirror wins; with an
    // actor, grants derive from the backend definition; with neither,
    // no mirror is invented and the server authorizes.
    permissions:
      anyConfig.permissions ??
      (anyConfig.resource && anyConfig.actor
        ? derivePermissionsFromResource(anyConfig.resource, anyConfig.actor)
        : undefined),
    metadata: anyConfig.metadata ?? derivedContract?.metadata,
    search: anyConfig.search ?? derivedContract?.search,
    filter: anyConfig.filter ?? derivedContract?.filter,
    softDelete: anyConfig.softDelete ?? derivedContract?.softDelete,
    aggregate: anyConfig.aggregate ?? derivedContract?.aggregate,
    pagination: anyConfig.pagination ?? derivedContract?.pagination,
    workflow: anyConfig.workflow ?? derivedContract?.workflow,
    tenantField: anyConfig.tenantField ?? derivedContract?.tenantField,
    systemFields: Array.from(
      new Set([...(derivedContract?.systemFields ?? []), ...(anyConfig.systemFields ?? [])])
    ),
    _isCollection: true,
    getField: (key: string) => (derivedFields as any)[key],
    getFieldKeys: () => fieldKeys,
  };

  return Object.freeze(collection);
}
