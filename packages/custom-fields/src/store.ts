/**
 * CustomFieldDefStore — the persistence port for runtime custom field
 * definitions. (RFC 0002 §3.1 — no schema is imposed; the optional factories
 * in `./schema/*` define the canonical row shape.)
 */

import type { CustomFieldDefinition, PluginTenantScope } from "@honocube/contracts";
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
export class CustomFieldDuplicateError extends Error {
  readonly status = 409;
  readonly code = "CUSTOM_FIELD_DUPLICATE";
  constructor(collection: string, name: string) {
    super(
      `A custom field named "${name}" already exists for collection "${collection}" under this tenant.`
    );
    this.name = "CustomFieldDuplicateError";
  }
}

export function isCustomFieldDuplicateError(
  error: unknown
): error is CustomFieldDuplicateError {
  return (
    error instanceof CustomFieldDuplicateError ||
    (typeof error === "object" &&
      error !== null &&
      (error as { code?: unknown }).code === "CUSTOM_FIELD_DUPLICATE")
  );
}

/** Throws CustomFieldDuplicateError on a (collection, name, tenant) clash. */
export function assertNoDuplicateDefinition(
  existing: Iterable<CustomFieldDefinition>,
  candidate: CustomFieldDefinition
): void {
  for (const def of existing) {
    if (
      def.id !== candidate.id &&
      def.collection === candidate.collection &&
      def.name === candidate.name &&
      tenantIdsEqual(def.tenantId, candidate.tenantId)
    ) {
      throw new CustomFieldDuplicateError(candidate.collection, candidate.name);
    }
  }
}

export interface CustomFieldDefStore {
  // Every operation takes an explicit tenant scope (C4): another
  // tenant's definition reads as absent, cannot be updated/deleted,
  // and is never applied to this tenant's writes. Cross-tenant id
  // reuse throws 409. Operator code passes SYSTEM_TENANT_SCOPE.
  list(scope: PluginTenantScope, collection?: string): CustomFieldDefinition[] | Promise<CustomFieldDefinition[]>;
  get(id: string, scope: PluginTenantScope): (CustomFieldDefinition | undefined) | Promise<CustomFieldDefinition | undefined>;
  create(definition: CustomFieldDefinition, scope?: PluginTenantScope): CustomFieldDefinition | Promise<CustomFieldDefinition>;
  update(
    id: string,
    updates: Partial<CustomFieldDefinition>,
    scope: PluginTenantScope
  ): (CustomFieldDefinition | undefined) | Promise<CustomFieldDefinition | undefined>;
  delete(id: string, scope: PluginTenantScope): boolean | Promise<boolean>;
  clear(scope: PluginTenantScope): void | Promise<void>;
}

export function createMemoryCustomFieldDefStore(
  initialDefinitions: CustomFieldDefinition[] = []
): CustomFieldDefStore {
  const store = new Map<string, CustomFieldDefinition>();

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
  }, "custom-fields.store");
}
