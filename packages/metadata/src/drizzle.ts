/**
 * Drizzle-backed metadata stores (optional — import from
 * `@honocube/metadata/drizzle`).
 *
 * Bring your own tables: copy the per-dialect gists from the
 * feature-tables guide into your schema/migration (or declare them
 * with the shipped `./schema/*` factories), then pass `{ db, table }`.
 * Existing tables with different JS property names work via the
 * `columns` mapping; differing storage shapes via `transforms`.
 * Honocube never creates the tables.
 *
 * Definitions: one table; `tenant_id ''` is a shared definition
 * (or a plain definition when tenancy is not enabled), a tenant id
 * is that tenant's own, shadowing the shared `(resource, name)` for
 * that tenant only. Values: one store per resource, tenant-scoped,
 * bound to that resource's own `<resource>_metadatas` table — the
 * table is the resource scope, so there is no resource column.
 *
 * Values are shaped by the actual declared column: JSON fields are
 * native values in `jsonb`/`json` columns and JSON text in text
 * columns; `defaultValue` is JSON-encoded so its type round-trips
 * (number 5, string "5", boolean, object); `required` is a boolean
 * except plain-integer columns. Reads tolerate legacy rows.
 *
 * Uniqueness: one definition per (tenant, resource, name) and one
 * values row per (record, tenant), enforced by the shipped unique
 * indexes. Shared/plain definitions and unstamped values rows use
 * the `''` tenant sentinel (the column is NOT NULL) so the unique
 * index covers them too; they read back as `tenantId: undefined`.
 * Clean break (pre-stable, development mode): the definitions table
 * must have the `tenant_id` column from the current gist — there is
 * no legacy-table shim; recreate the table from the fresh gist.
 */

import { eq, and, or, isNull, sql } from "drizzle-orm";
import type {
  CustomObjectDefinition,
  CustomRecord,
  MetadataFieldDefinition,
  MetadataRecord,
  MetadataValues,
  PluginTenantScope,
  SettingRecord,
  SettingsStore,
  TableAdapterOptions,
} from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  createColumnMapper,
  shapeJsonForColumn,
  isNativeJsonColumn,
  parseJsonColumn,
  shapeBooleanForColumn,
  parseBooleanColumn,
} from "@honocube/contracts";
import type {
  CustomObjectStore,
  CustomRecordStore,
  MetadataDefinitionStore,
  MetadataValueStore,
} from "./store.js";
import {
  CustomRecordDuplicateError,
  assertDefinitionCreateAllowed,
  assertNoDuplicateCustomObject,
  assertNoDuplicateDefinition,
  customRecordStampForScope,
  customRecordVisibleTo,
  definitionStampForScope,
  definitionVisibleTo,
  definitionWritableBy,
} from "./store.js";
import { PluginTenantConflictError } from "@honocube/contracts";

/** Canonical definition fields the adapter maps onto your table. */
export type MetadataDefinitionField =
  | "id" | "tenantId" | "resource" | "name" | "label" | "type" | "options"
  | "defaultValue" | "placeholder" | "description" | "required"
  | "position";

export const METADATA_DEFINITION_FIELDS: readonly MetadataDefinitionField[] = [
  "id", "tenantId", "resource", "name", "label", "type", "options",
  "defaultValue", "placeholder", "description", "required",
  "position",
];

export type DrizzleMetadataDefinitionStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, MetadataDefinitionField>;

export function createDrizzleMetadataDefinitionStore<TDb = any, TTable = any>(
  options: DrizzleMetadataDefinitionStoreOptions<TDb, TTable>
): MetadataDefinitionStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<MetadataDefinitionField>({
    table,
    fields: METADATA_DEFINITION_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "metadata definition store",
  });
  const col = (field: MetadataDefinitionField) => mapper.column(field) as any;

  const toValues = (d: MetadataFieldDefinition) =>
    mapper.toDbValues({
      id: d.id,
      tenantId: d.tenantId ?? "",
      resource: d.resource,
      name: d.name,
      label: d.label,
      type: d.type,
      options: shapeJsonForColumn(col("options"), d.options ?? null),
      // JSON-encoded (shapeJsonForColumn): type-preserving, unlike
      // the legacy String(value). Null/absent both store SQL NULL.
      defaultValue:
        d.defaultValue === undefined
          ? null
          : shapeJsonForColumn(col("defaultValue"), d.defaultValue),
      placeholder: d.placeholder ?? null,
      description: d.description ?? null,
      required: shapeBooleanForColumn(col("required"), d.required ?? null),
      position: d.position ?? null,
    });

  const fromRow = (row: any): MetadataFieldDefinition => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      tenantId: (r.tenantId as string | null) ? (r.tenantId as string) : undefined,
      resource: r.resource as string,
      name: r.name as string,
      label: r.label as string,
      type: r.type as MetadataFieldDefinition["type"],
      options: parseJsonColumn(r.options),
      defaultValue: parseJsonColumn(r.defaultValue),
      placeholder: (r.placeholder as string | null) ?? undefined,
      description: (r.description as string | null) ?? undefined,
      required: parseBooleanColumn(r.required),
      position: (r.position as number | null) ?? undefined,
    };
  };

  const getRaw = async (id: string) => {
    const rows = await db.select().from(table).where(eq(col("id"), id)).limit(1);
    return rows.length > 0 ? fromRow(rows[0]) : undefined;
  };

  /**
   * SQL visibility predicate for a scope: tenant = shared ('') +
   * own; single = plain ('') only; system = every row (undefined).
   * JS `definitionVisibleTo` stays as the backstop on reads.
   */
  const visibleCond = (scope: PluginTenantScope) => {
    if (scope.mode === "system") return undefined;
    if (scope.mode === "single") return eq(col("tenantId"), "");
    return or(eq(col("tenantId"), ""), eq(col("tenantId"), scope.tenantId));
  };
  const andAll = (conds: any[]) => {
    const present = conds.filter(Boolean);
    return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
  };

  /** Clean duplicate error; the unique index is the race backstop. */
  const assertNoDuplicate = async (candidate: MetadataFieldDefinition) => {
    const rows = await db
      .select()
      .from(table)
      .where(
        and(
          eq(col("tenantId"), candidate.tenantId ?? ""),
          eq(col("resource"), candidate.resource),
          eq(col("name"), candidate.name)
        )
      );
    assertNoDuplicateDefinition(rows.map(fromRow), candidate);
  };

  return {
    inTransaction(tx) {
      return createDrizzleMetadataDefinitionStore({
        ...options,
        db: typeof tx?.getDb === "function" ? tx.getDb() : tx,
      });
    },
    async list(scope, resource) {
      let query = db.select().from(table).$dynamic();
      const cond = andAll([
        visibleCond(scope),
        resource ? eq(col("resource"), resource) : undefined,
      ]);
      if (cond) query = query.where(cond);
      const rows = await query;
      let items = rows
        .map(fromRow)
        .filter((d: MetadataFieldDefinition) => definitionVisibleTo(scope, d));
      if (resource) items = items.filter((d: MetadataFieldDefinition) => d.resource === resource);
      items.sort((a: MetadataFieldDefinition, b: MetadataFieldDefinition) => (a.position ?? 0) - (b.position ?? 0));
      return items;
    },
    async get(scope, id) {
      const item = await getRaw(id);
      return item && definitionVisibleTo(scope, item) ? item : undefined;
    },
    async create(scope, definition) {
      const stamp = definitionStampForScope(scope, definition);
      const item: MetadataFieldDefinition = {
        ...definition,
        tenantId: stamp,
        id: definition.id || `md_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      };
      const existing = await getRaw(item.id);
      assertDefinitionCreateAllowed(existing, stamp);
      await assertNoDuplicate(item);
      if (existing) await db.update(table).set(toValues(item)).where(eq(col("id"), item.id));
      else await db.insert(table).values(toValues(item));
      return item;
    },
    async update(scope, id, updates) {
      const existing = await getRaw(id);
      if (!existing || !definitionWritableBy(scope, existing)) return undefined;
      if (
        updates.tenantId !== undefined &&
        (updates.tenantId || undefined) !== existing.tenantId
      ) {
        throw new PluginTenantConflictError(
          "tenantId is immutable; a definition cannot be moved to another tenant."
        );
      }
      const updated = { ...existing, ...updates, id, tenantId: existing.tenantId };
      await assertNoDuplicate(updated);
      await db.update(table).set(toValues(updated)).where(eq(col("id"), id));
      return updated;
    },
    async delete(scope, id) {
      const existing = await getRaw(id);
      if (!existing || !definitionWritableBy(scope, existing)) return false;
      await db.delete(table).where(eq(col("id"), id));
      return true;
    },
    async clear(scope) {
      if (scope.mode === "system") {
        await db.delete(table);
        return;
      }
      // Tenant clears only its own (never shared); single clears plain.
      const owner = scope.mode === "single" ? "" : scope.tenantId;
      await db.delete(table).where(eq(col("tenantId"), owner));
    },
  };
}

/** Canonical value-row fields the adapter maps onto your metadatas table. */
export type MetadataValueField =
  | "id" | "recordId" | "tenantId" | "values" | "createdAt" | "updatedAt";

export const METADATA_VALUE_FIELDS: readonly MetadataValueField[] = [
  "id", "recordId", "tenantId", "values", "createdAt", "updatedAt",
];

export type DrizzleMetadataValueStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, MetadataValueField> & {
    /** The resource this table belongs to, e.g. "purchase_orders". */
    resource: string;
  };

/**
 * Drizzle-backed {@link MetadataValueStore} for one resource's
 * `<resource>_metadatas` table. `set` upserts the single
 * (record, tenant) row; the unique index is the race backstop.
 */
export function createDrizzleMetadataValueStore<TDb = any, TTable = any>(
  options: DrizzleMetadataValueStoreOptions<TDb, TTable>
): MetadataValueStore {
  if (!options?.resource) {
    throw new Error(
      "createDrizzleMetadataValueStore: resource is required — a value store " +
        "belongs to exactly one resource (its metadatas table)."
    );
  }
  const { db, table, resource } = options as { db: any; table: any; resource: string };
  const mapper = createColumnMapper<MetadataValueField>({
    table,
    fields: METADATA_VALUE_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: `metadata value store for "${resource}"`,
  });
  const col = (field: MetadataValueField) => mapper.column(field) as any;
  const tenantCond = (scope: PluginTenantScope) =>
    tenantScopeCondition(scope, col("tenantId"), { eq, or, isNull });
  const andAll = (conds: any[]) => {
    const present = conds.filter(Boolean);
    return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
  };

  const fromRow = (row: any): MetadataRecord => {
    const r = mapper.fromDbRow(row);
    const tenantId = r.tenantId as string | null;
    return {
      resource,
      recordId: String(r.recordId),
      tenantId: tenantId ? tenantId : undefined,
      values: (parseJsonColumn(r.values) ?? {}) as MetadataValues,
      createdAt: Number(r.createdAt),
      updatedAt: Number(r.updatedAt),
    };
  };

  const getRaw = async (scope: PluginTenantScope, recordId: string) => {
    const rows = await db
      .select()
      .from(table)
      .where(andAll([eq(col("recordId"), recordId), tenantCond(scope)]))
      .limit(1);
    const row = rows.length > 0 ? fromRow(rows[0]) : undefined;
    return row && tenantScopeMatches(scope, row.tenantId) ? row : undefined;
  };

  return {
    resource,
    inTransaction(tx) {
      // Same table/mapping, bound to the mutation transaction's db so
      // payload metadata commits or rolls back with the record.
      return createDrizzleMetadataValueStore({
        ...options,
        db: typeof tx?.getDb === "function" ? tx.getDb() : tx,
      });
    },
    enlistSetStatement(scope, recordId, values, tx) {
      // One upsert statement for the driver batch: insert, or update
      // values/updated_at on the gist's unique (record_id, tenant_id)
      // index (created_at and id of the existing row are kept).
      const batchDb = typeof tx?.getDb === "function" ? tx.getDb() : db;
      const now = Date.now();
      const tenantId = scope.mode === "system" ? "" : scope.tenantId;
      const insertValues = mapper.toDbValues({
        id: `mdv_${now}_${Math.random().toString(36).substring(2, 9)}`,
        recordId: typeof recordId === "string" ? recordId : String(recordId),
        tenantId,
        values: shapeJsonForColumn(col("values"), { ...values }),
        createdAt: now,
        updatedAt: now,
      });
      // A SQL parent-id expression must reach the statement as-is,
      // not stringified (batch create with a generated id).
      if (recordId !== null && typeof recordId === "object") {
        insertValues[mapper.property("recordId")] = recordId;
      }
      const updateValues = mapper.toDbValues({
        values: shapeJsonForColumn(col("values"), { ...values }),
        updatedAt: now,
      });
      const insert = batchDb.insert(table).values(insertValues);
      if (typeof insert.onDuplicateKeyUpdate === "function") {
        // MySQL (simulated/SQL-generation in tests; no live harness).
        return insert.onDuplicateKeyUpdate({ set: updateValues });
      }
      return insert.onConflictDoUpdate({
        target: [col("recordId"), col("tenantId")],
        set: updateValues,
      });
    },
    async get(scope, recordId) {
      return getRaw(scope, recordId);
    },
    async set(scope, recordId, values) {
      const tenantId = scope.mode === "system" ? undefined : scope.tenantId;
      const existing = await getRaw(scope, recordId);
      const now = Date.now();
      const record: MetadataRecord = {
        resource,
        recordId,
        tenantId: existing?.tenantId ?? tenantId,
        values: { ...values },
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      const canonical = {
        recordId,
        tenantId: record.tenantId ?? "",
        values: shapeJsonForColumn(col("values"), record.values),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
      };
      if (existing) {
        await db
          .update(table)
          .set(mapper.toDbValues(canonical))
          .where(andAll([eq(col("recordId"), recordId), tenantCond(scope)]));
      } else {
        await db.insert(table).values(
          mapper.toDbValues({
            id: `mdv_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
            ...canonical,
          })
        );
      }
      return record;
    },
    async delete(scope, recordId) {
      const existing = await getRaw(scope, recordId);
      if (!existing) return false;
      await db
        .delete(table)
        .where(andAll([eq(col("recordId"), recordId), tenantCond(scope)]));
      return true;
    },
    async clear(scope) {
      const cond = tenantCond(scope);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
    },
  };
}

/** Canonical custom-object fields the adapter maps onto your table. */
export type CustomObjectFieldName =
  | "id" | "tenantId" | "name" | "label" | "pluralLabel" | "fields"
  | "createdAt" | "updatedAt";

export const CUSTOM_OBJECT_FIELDS: readonly CustomObjectFieldName[] = [
  "id", "tenantId", "name", "label", "pluralLabel", "fields",
  "createdAt", "updatedAt",
];

export type DrizzleCustomObjectStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, CustomObjectFieldName>;

/**
 * Drizzle-backed {@link CustomObjectStore} over the developer-owned
 * `custom_objects` table (gist / `declareCustomObjectTable`).
 * Visibility, writability and stamping follow the definition rules:
 * tenant = shared + own (own shadows shared by name in the service
 * overlay), system = operator/shared, single = plain only.
 */
export function createDrizzleCustomObjectStore<TDb = any, TTable = any>(
  options: DrizzleCustomObjectStoreOptions<TDb, TTable>
): CustomObjectStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<CustomObjectFieldName>({
    table,
    fields: CUSTOM_OBJECT_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "custom object store",
  });
  const col = (field: CustomObjectFieldName) => mapper.column(field) as any;

  const toValues = (o: CustomObjectDefinition) =>
    mapper.toDbValues({
      id: o.id,
      tenantId: o.tenantId ?? "",
      name: o.name,
      label: o.label,
      pluralLabel: o.pluralLabel ?? null,
      fields: shapeJsonForColumn(col("fields"), o.fields ?? []),
      createdAt: o.createdAt ?? Date.now(),
      updatedAt: o.updatedAt ?? Date.now(),
    });

  const fromRow = (row: any): CustomObjectDefinition => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      tenantId: (r.tenantId as string | null) ? (r.tenantId as string) : undefined,
      name: r.name as string,
      label: r.label as string,
      pluralLabel: (r.pluralLabel as string | null) ?? undefined,
      fields: (parseJsonColumn(r.fields) ?? []) as CustomObjectDefinition["fields"],
      createdAt: Number(r.createdAt),
      updatedAt: Number(r.updatedAt),
    };
  };

  const getRaw = async (id: string) => {
    const rows = await db.select().from(table).where(eq(col("id"), id)).limit(1);
    return rows.length > 0 ? fromRow(rows[0]) : undefined;
  };

  const visibleCond = (scope: PluginTenantScope) => {
    if (scope.mode === "system") return undefined;
    if (scope.mode === "single") return eq(col("tenantId"), "");
    return or(eq(col("tenantId"), ""), eq(col("tenantId"), scope.tenantId));
  };

  /** Clean duplicate error; the unique index is the race backstop. */
  const assertNoDuplicate = async (candidate: CustomObjectDefinition) => {
    const rows = await db
      .select()
      .from(table)
      .where(
        and(
          eq(col("tenantId"), candidate.tenantId ?? ""),
          eq(col("name"), candidate.name)
        )
      );
    assertNoDuplicateCustomObject(rows.map(fromRow), candidate);
  };

  return {
    async list(scope) {
      let query = db.select().from(table).$dynamic();
      const cond = visibleCond(scope);
      if (cond) query = query.where(cond);
      const rows = await query;
      return rows
        .map(fromRow)
        .filter((o: CustomObjectDefinition) => definitionVisibleTo(scope, o))
        .sort((a: CustomObjectDefinition, b: CustomObjectDefinition) =>
          a.name.localeCompare(b.name)
        );
    },
    async get(scope, id) {
      const item = await getRaw(id);
      return item && definitionVisibleTo(scope, item) ? item : undefined;
    },
    async create(scope, object) {
      const stamp = definitionStampForScope(scope, object);
      const now = Date.now();
      const existing = object.id ? await getRaw(object.id) : undefined;
      const item: CustomObjectDefinition = {
        ...object,
        tenantId: stamp,
        id: object.id || `co_${now}_${Math.random().toString(36).substring(2, 7)}`,
        createdAt: existing?.createdAt ?? object.createdAt ?? now,
        updatedAt: now,
      };
      assertDefinitionCreateAllowed(existing, stamp);
      await assertNoDuplicate(item);
      if (existing) await db.update(table).set(toValues(item)).where(eq(col("id"), item.id));
      else await db.insert(table).values(toValues(item));
      return item;
    },
    async update(scope, id, updates) {
      const existing = await getRaw(id);
      if (!existing || !definitionWritableBy(scope, existing)) return undefined;
      if (
        updates.tenantId !== undefined &&
        (updates.tenantId || undefined) !== existing.tenantId
      ) {
        throw new PluginTenantConflictError(
          "tenantId is immutable; an object cannot be moved to another tenant."
        );
      }
      if (updates.name !== undefined && updates.name !== existing.name) {
        throw new PluginTenantConflictError(
          "name is immutable; an object cannot be renamed (records address it by name)."
        );
      }
      const updated: CustomObjectDefinition = {
        ...existing,
        ...updates,
        id,
        name: existing.name,
        tenantId: existing.tenantId,
        createdAt: existing.createdAt,
        updatedAt: Date.now(),
      };
      await assertNoDuplicate(updated);
      await db.update(table).set(toValues(updated)).where(eq(col("id"), id));
      return updated;
    },
    async delete(scope, id) {
      const existing = await getRaw(id);
      if (!existing || !definitionWritableBy(scope, existing)) return false;
      await db.delete(table).where(eq(col("id"), id));
      return true;
    },
    async clear(scope) {
      if (scope.mode === "system") {
        await db.delete(table);
        return;
      }
      const owner = scope.mode === "single" ? "" : scope.tenantId;
      await db.delete(table).where(eq(col("tenantId"), owner));
    },
  };
}

/** Canonical custom-record fields the adapter maps onto your table. */
export type CustomRecordFieldName =
  | "id" | "tenantId" | "objectName" | "values" | "createdAt" | "updatedAt";

export const CUSTOM_RECORD_FIELDS: readonly CustomRecordFieldName[] = [
  "id", "tenantId", "objectName", "values", "createdAt", "updatedAt",
];

export type DrizzleCustomRecordStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, CustomRecordFieldName>;

/**
 * Drizzle-backed {@link CustomRecordStore} over the developer-owned
 * `custom_records` table (gist / `declareCustomRecordTable`). List
 * scopes by tenant + object in SQL (the `(tenant_id, object_name)`
 * index); filter/search/sort semantics are the service's portable
 * query over that bounded set — identical on every dialect, never
 * silently dialect-dependent.
 */
export function createDrizzleCustomRecordStore<TDb = any, TTable = any>(
  options: DrizzleCustomRecordStoreOptions<TDb, TTable>
): CustomRecordStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<CustomRecordFieldName>({
    table,
    fields: CUSTOM_RECORD_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "custom record store",
  });
  const col = (field: CustomRecordFieldName) => mapper.column(field) as any;

  const fromRow = (row: any): CustomRecord => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      tenantId: (r.tenantId as string | null) ? (r.tenantId as string) : undefined,
      objectName: r.objectName as string,
      values: (parseJsonColumn(r.values) ?? {}) as MetadataValues,
      createdAt: Number(r.createdAt),
      updatedAt: Number(r.updatedAt),
    };
  };

  const getRaw = async (id: string) => {
    const rows = await db.select().from(table).where(eq(col("id"), id)).limit(1);
    return rows.length > 0 ? fromRow(rows[0]) : undefined;
  };

  /**
   * SQL scope predicate: tenant = own rows only (no shared-record
   * visibility); single = plain (''); system = every row
   * (undefined). JS `customRecordVisibleTo` is the read backstop.
   */
  const scopeCond = (scope: PluginTenantScope) => {
    if (scope.mode === "system") return undefined;
    if (scope.mode === "single") return eq(col("tenantId"), "");
    return eq(col("tenantId"), scope.tenantId);
  };
  const andAll = (conds: any[]) => {
    const present = conds.filter(Boolean);
    return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
  };

  return {
    async list(scope, objectName) {
      const cond = andAll([scopeCond(scope), eq(col("objectName"), objectName)]);
      const rows = await db.select().from(table).where(cond);
      return rows
        .map(fromRow)
        .filter(
          (r: CustomRecord) =>
            r.objectName === objectName && customRecordVisibleTo(scope, r)
        );
    },
    async get(scope, id) {
      const item = await getRaw(id);
      return item && customRecordVisibleTo(scope, item) ? item : undefined;
    },
    async create(scope, record) {
      const stamp = customRecordStampForScope(scope, record);
      const existing = await getRaw(record.id);
      if (existing) {
        if (
          (existing.tenantId ?? undefined) !== stamp ||
          existing.objectName !== record.objectName
        ) {
          throw new PluginTenantConflictError(
            "A custom record with this id already exists under another tenant or object."
          );
        }
        throw new CustomRecordDuplicateError(record.id);
      }
      const item: CustomRecord = { ...record, tenantId: stamp };
      await db.insert(table).values(
        mapper.toDbValues({
          id: item.id,
          tenantId: item.tenantId ?? "",
          objectName: item.objectName,
          values: shapeJsonForColumn(col("values"), item.values ?? {}),
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        })
      );
      return item;
    },
    async update(scope, id, values) {
      const existing = await getRaw(id);
      if (!existing || !customRecordVisibleTo(scope, existing)) return undefined;
      const updated: CustomRecord = {
        ...existing,
        values: { ...values },
        updatedAt: Date.now(),
      };
      await db
        .update(table)
        .set(
          mapper.toDbValues({
            values: shapeJsonForColumn(col("values"), updated.values),
            updatedAt: updated.updatedAt,
          })
        )
        .where(eq(col("id"), id));
      return updated;
    },
    async delete(scope, id) {
      const existing = await getRaw(id);
      if (!existing || !customRecordVisibleTo(scope, existing)) return false;
      await db.delete(table).where(eq(col("id"), id));
      return true;
    },
    async count(scope, objectName) {
      const cond = andAll([scopeCond(scope), eq(col("objectName"), objectName)]);
      const rows = await db
        .select({ value: sql`count(*)` })
        .from(table)
        .where(cond);
      return Number(rows[0]?.value ?? 0);
    },
    async clear(scope, objectName) {
      const cond = andAll([
        scopeCond(scope),
        objectName ? eq(col("objectName"), objectName) : undefined,
      ]);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
    },
  };
}

/** Canonical settings fields the adapter maps onto your table. */
export type SettingsField = "tenantId" | "key" | "value" | "updatedAt";

export const SETTINGS_FIELDS: readonly SettingsField[] = [
  "tenantId", "key", "value", "updatedAt",
];

export type DrizzleSettingsStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, SettingsField>;

/**
 * Drizzle settings store over the developer's own `settings` table
 * (`declareSettingsTable` gist). One row per (tenant, key);
 * `tenant_id ''` is the single-mode bucket. Every operation is
 * scoped in SQL by the caller's tenant — another tenant's settings
 * are absent, never readable. `value` is JSON-encoded text in the
 * canonical table (type-preserving); a native json/jsonb column
 * also works via the column shaping below.
 */
export function createDrizzleSettingsStore<TDb = any, TTable = any>(
  options: DrizzleSettingsStoreOptions<TDb, TTable>
): SettingsStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<SettingsField>({
    table,
    fields: SETTINGS_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "settings store",
  });
  const col = (field: SettingsField) => mapper.column(field) as any;
  const bucket = (scope: PluginTenantScope) =>
    scope.mode === "single" ? "" : scope.tenantId;
  const whereKey = (scope: PluginTenantScope, key: string) =>
    and(eq(col("tenantId"), bucket(scope)), eq(col("key"), key));

  const fromRow = (row: any): SettingRecord => {
    const r = mapper.fromDbRow(row);
    const raw = r.value;
    return {
      tenantId: r.tenantId ? (r.tenantId as string) : undefined,
      key: r.key as string,
      value: typeof raw === "string" ? JSON.parse(raw) : raw,
      updatedAt: new Date(Number(r.updatedAt)).toISOString(),
    };
  };
  const toValues = (scope: PluginTenantScope, record: SettingRecord) =>
    mapper.toDbValues({
      tenantId: bucket(scope),
      key: record.key,
      // A stored null is a value, not SQL NULL: text columns keep
      // its JSON text ("null"); native JSON columns keep JSON null.
      value: isNativeJsonColumn(col("value"))
        ? record.value
        : JSON.stringify(record.value),
      updatedAt: Date.parse(record.updatedAt) || Date.now(),
    });

  return {
    async get(scope, key) {
      const [row] = await db
        .select()
        .from(table)
        .where(whereKey(scope, key))
        .limit(1);
      return row ? fromRow(row) : undefined;
    },
    async list(scope) {
      const rows = await db
        .select()
        .from(table)
        .where(eq(col("tenantId"), bucket(scope)));
      return rows.map(fromRow);
    },
    async set(scope, record) {
      const values = toValues(scope, record);
      const insert = db.insert(table).values(values);
      // Insert-or-replace on the (tenant_id, key) unique index;
      // feature-detected per dialect builder (MySQL vs PG/SQLite).
      if (typeof insert.onDuplicateKeyUpdate === "function") {
        await insert.onDuplicateKeyUpdate({ set: values });
      } else {
        await insert.onConflictDoUpdate({
          target: [col("tenantId"), col("key")],
          set: values,
        });
      }
      return {
        ...record,
        tenantId: scope.mode === "single" ? undefined : scope.tenantId,
      };
    },
    async delete(scope, key) {
      const existing = await this.get(scope, key);
      if (!existing) return false;
      await db.delete(table).where(whereKey(scope, key));
      return true;
    },
  };
}
