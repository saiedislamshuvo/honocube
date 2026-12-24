/**
 * Metadata persistence ports (RFC 0002 §3.1 — no schema is imposed;
 * the factories in `./schema/*` define the canonical row shapes and
 * the developer owns the migration).
 *
 * Two ports, two tables:
 *
 * - {@link MetadataDefinitionStore} — typed field definitions, one
 *   shared table (default `metadata_definitions`), scoped by resource
 *   + tenant.
 * - {@link MetadataValueStore} — values for ONE resource, in that
 *   resource's own `<resource>_metadatas` table (e.g.
 *   `purchase_order_metadatas`): one row per record holding a JSON
 *   values object. The developer passes one value store per
 *   metadata-enabled resource, explicitly — there is no implicit
 *   in-memory default and no shared all-resources values table.
 */

import type {
  MetadataFieldDefinition,
  MetadataRecord,
  MetadataValues,
  PluginTenantScope,
} from "@honocube/contracts";
import {
  tagMemoryStore,
  tenantScopeMatches,
  tenantIdsEqual,
  assertTenantCreateAllowed,
  assertTenantImmutable,
} from "@honocube/contracts";

/**
 * A definition already exists for (resource, name, tenant). The
 * Drizzle tables enforce this with a unique index; the memory store
 * enforces the same rule so behaviour does not depend on the store.
 * Unstamped (legacy/global) definitions form one tenant bucket.
 */
export class MetadataDefinitionDuplicateError extends Error {
  readonly status = 409;
  readonly code = "METADATA_DEFINITION_DUPLICATE";
  constructor(resource: string, name: string) {
    super(
      `A metadata field named "${name}" already exists for resource "${resource}" under this tenant.`
    );
    this.name = "MetadataDefinitionDuplicateError";
  }
}

export function isMetadataDefinitionDuplicateError(
  error: unknown
): error is MetadataDefinitionDuplicateError {
  return (
    error instanceof MetadataDefinitionDuplicateError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "METADATA_DEFINITION_DUPLICATE")
  );
}

/** Throws MetadataDefinitionDuplicateError on a (resource, name, tenant) clash. */
export function assertNoDuplicateDefinition(
  existing: Iterable<MetadataFieldDefinition>,
  candidate: MetadataFieldDefinition
): void {
  for (const def of existing) {
    if (
      def.id !== candidate.id &&
      def.resource === candidate.resource &&
      def.name === candidate.name &&
      tenantIdsEqual(def.tenantId, candidate.tenantId)
    ) {
      throw new MetadataDefinitionDuplicateError(candidate.resource, candidate.name);
    }
  }
}

export interface MetadataDefinitionStore {
  // Every operation takes an explicit tenant scope (C4): another
  // tenant's definition reads as absent, cannot be updated/deleted,
  // and is never applied to this tenant's writes. Cross-tenant id
  // reuse throws 409. Operator code passes SYSTEM_TENANT_SCOPE.
  list(
    scope: PluginTenantScope,
    resource?: string
  ): MetadataFieldDefinition[] | Promise<MetadataFieldDefinition[]>;
  get(
    id: string,
    scope: PluginTenantScope
  ): (MetadataFieldDefinition | undefined) | Promise<MetadataFieldDefinition | undefined>;
  create(
    definition: MetadataFieldDefinition,
    scope?: PluginTenantScope
  ): MetadataFieldDefinition | Promise<MetadataFieldDefinition>;
  update(
    id: string,
    updates: Partial<MetadataFieldDefinition>,
    scope: PluginTenantScope
  ): (MetadataFieldDefinition | undefined) | Promise<MetadataFieldDefinition | undefined>;
  delete(id: string, scope: PluginTenantScope): boolean | Promise<boolean>;
  clear(scope: PluginTenantScope): void | Promise<void>;
  /**
   * Rebinds the store to the mutation's active database transaction
   * (Drizzle store), so definition reads inside the writeSink do not
   * go through a second connection while the transaction is open
   * (single-connection drivers refuse that outright).
   */
  inTransaction?(tx: any): MetadataDefinitionStore;
}

export function createMemoryMetadataDefinitionStore(
  initialDefinitions: MetadataFieldDefinition[] = []
): MetadataDefinitionStore {
  const store = new Map<string, MetadataFieldDefinition>();

  for (const def of initialDefinitions) {
    assertNoDuplicateDefinition(store.values(), def);
    store.set(def.id, def);
  }

  return tagMemoryStore(
    {
      list(scope, resource) {
        let items = Array.from(store.values()).filter((d) =>
          tenantScopeMatches(scope, d.tenantId)
        );
        if (resource) items = items.filter((d) => d.resource === resource);
        items.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
        return items;
      },
      get(id, scope) {
        const item = store.get(id);
        return item && tenantScopeMatches(scope, item.tenantId) ? item : undefined;
      },
      create(definition, scope) {
        const item = {
          ...definition,
          id:
            definition.id ||
            `md_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        };
        const existing = store.get(item.id);
        assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), item.tenantId, scope);
        assertNoDuplicateDefinition(store.values(), item);
        store.set(item.id, item);
        return item;
      },
      update(id, updates, scope) {
        const existing = store.get(id);
        if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
        assertTenantImmutable(existing.tenantId, updates.tenantId);
        const updated = { ...existing, ...updates, id, tenantId: existing.tenantId };
        assertNoDuplicateDefinition(store.values(), updated);
        store.set(id, updated);
        return updated;
      },
      delete(id, scope) {
        const existing = store.get(id);
        if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
        return store.delete(id);
      },
      clear(scope) {
        for (const [id, def] of store) {
          if (tenantScopeMatches(scope, def.tenantId)) store.delete(id);
        }
      },
    },
    "metadata.definitions"
  );
}

/**
 * Values for one resource. The store is bound to its resource at
 * construction (the table IS the resource scope — there is no
 * resource column to filter or leak across), so operations take only
 * the tenant scope and the record id. One row per (record, tenant);
 * `set` is an upsert of the whole values object. Validation against
 * definitions is the service's job, not the store's.
 */
export interface MetadataValueStore {
  /** The resource this store's table belongs to. */
  readonly resource: string;
  get(
    scope: PluginTenantScope,
    recordId: string
  ): (MetadataRecord | undefined) | Promise<MetadataRecord | undefined>;
  set(
    scope: PluginTenantScope,
    recordId: string,
    values: MetadataValues
  ): MetadataRecord | Promise<MetadataRecord>;
  delete(scope: PluginTenantScope, recordId: string): boolean | Promise<boolean>;
  clear(scope: PluginTenantScope): void | Promise<void>;
  /**
   * Rebinds the store to the mutation's active database transaction
   * (Drizzle store), so payload metadata written through the kernel
   * writeSink commits or rolls back with the record. Stores without
   * this (memory/custom) are deferred to after-commit by the plugin —
   * never written during an open transaction/batch they cannot join.
   */
  inTransaction?(tx: any): MetadataValueStore;
  /**
   * Builds (does not execute) the upsert statement for one values
   * row, bound to the mutation's db, so the kernel can enlist it in
   * the same atomic driver batch as the record write. Requires the
   * gist's unique `(record_id, tenant_id)` index. `recordId` may be a
   * SQL parent-id expression in batch mode.
   */
  enlistSetStatement?(
    scope: PluginTenantScope,
    recordId: string | unknown,
    values: MetadataValues,
    tx: any
  ): any;
}

export function createMemoryMetadataValueStore(resource: string): MetadataValueStore {
  if (!resource || typeof resource !== "string") {
    throw new Error(
      "createMemoryMetadataValueStore: resource is required — a value store belongs to exactly one resource."
    );
  }
  const rows = new Map<string, MetadataRecord>();
  const key = (tenantId: string | undefined, recordId: string) =>
    `${tenantId ?? ""}\0${recordId}`;

  return tagMemoryStore(
    {
      resource,
      get(scope, recordId) {
        for (const row of rows.values()) {
          if (row.recordId === recordId && tenantScopeMatches(scope, row.tenantId)) {
            return { ...row, values: { ...row.values } };
          }
        }
        return undefined;
      },
      set(scope, recordId, values) {
        const tenantId = scope.mode === "system" ? undefined : scope.tenantId;
        const existing = rows.get(key(tenantId, recordId));
        const now = Date.now();
        const row: MetadataRecord = {
          resource,
          recordId,
          tenantId,
          values: { ...values },
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
        };
        rows.set(key(tenantId, recordId), row);
        return { ...row, values: { ...row.values } };
      },
      delete(scope, recordId) {
        for (const [k, row] of rows) {
          if (row.recordId === recordId && tenantScopeMatches(scope, row.tenantId)) {
            return rows.delete(k);
          }
        }
        return false;
      },
      clear(scope) {
        for (const [k, row] of rows) {
          if (tenantScopeMatches(scope, row.tenantId)) rows.delete(k);
        }
      },
    },
    `metadata.values.${resource}`
  );
}
