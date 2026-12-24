/**
 * MetadataFieldDefStore — the persistence port for runtime metadata field
 * definitions. (RFC 0002 §3.1 — no schema is imposed; the optional factories
 * in `./schema/*` define the canonical row shape.)
 */

import type { MetadataFieldDefinition, PluginTenantScope } from "@honocube/contracts";
import { tagMemoryStore } from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantIdsEqual,
  assertTenantCreateAllowed,
  assertTenantImmutable,
} from "@honocube/contracts";

/**
 * A definition already exists for (collection, name, tenant). The
 * Drizzle tables enforce this with a unique index; the memory store
 * enforces the same rule so behaviour does not depend on the store.
 * Unstamped (legacy/global) definitions form one tenant bucket.
 */
export class MetadataFieldDuplicateError extends Error {
  readonly status = 409;
  readonly code = "METADATA_FIELD_DUPLICATE";
  constructor(collection: string, name: string) {
    super(
      `A metadata field named "${name}" already exists for collection "${collection}" under this tenant.`
    );
    this.name = "MetadataFieldDuplicateError";
  }
}

export function isMetadataFieldDuplicateError(
  error: unknown
): error is MetadataFieldDuplicateError {
  return (
    error instanceof MetadataFieldDuplicateError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "METADATA_FIELD_DUPLICATE")
  );
}

/** Throws MetadataFieldDuplicateError on a (collection, name, tenant) clash. */
export function assertNoDuplicateDefinition(
  existing: Iterable<MetadataFieldDefinition>,
  candidate: MetadataFieldDefinition
): void {
  for (const def of existing) {
    if (
      def.id !== candidate.id &&
      def.collection === candidate.collection &&
      def.name === candidate.name &&
      tenantIdsEqual(def.tenantId, candidate.tenantId)
    ) {
      throw new MetadataFieldDuplicateError(candidate.collection, candidate.name);
    }
  }
}

export interface MetadataFieldDefStore {
  // Every operation takes an explicit tenant scope (C4): another
  // tenant's definition reads as absent, cannot be updated/deleted,
  // and is never applied to this tenant's writes. Cross-tenant id
  // reuse throws 409. Operator code passes SYSTEM_TENANT_SCOPE.
  list(scope: PluginTenantScope, collection?: string): MetadataFieldDefinition[] | Promise<MetadataFieldDefinition[]>;
  get(id: string, scope: PluginTenantScope): (MetadataFieldDefinition | undefined) | Promise<MetadataFieldDefinition | undefined>;
  create(definition: MetadataFieldDefinition, scope?: PluginTenantScope): MetadataFieldDefinition | Promise<MetadataFieldDefinition>;
  update(
    id: string,
    updates: Partial<MetadataFieldDefinition>,
    scope: PluginTenantScope
  ): (MetadataFieldDefinition | undefined) | Promise<MetadataFieldDefinition | undefined>;
  delete(id: string, scope: PluginTenantScope): boolean | Promise<boolean>;
  clear(scope: PluginTenantScope): void | Promise<void>;
}

export function createMemoryMetadataFieldDefStore(
  initialDefinitions: MetadataFieldDefinition[] = []
): MetadataFieldDefStore {
  const store = new Map<string, MetadataFieldDefinition>();

  for (const def of initialDefinitions) {
    assertNoDuplicateDefinition(store.values(), def);
    store.set(def.id, def);
  }

  return tagMemoryStore({
    list(scope, collection) {
      let items = Array.from(store.values()).filter((d) =>
        tenantScopeMatches(scope, d.tenantId)
      );
      if (collection) items = items.filter((d) => d.collection === collection);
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
        id: definition.id || `cf_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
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
  }, "metadata.store");
}
