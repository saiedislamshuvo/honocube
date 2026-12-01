/**
 * CustomFieldDefStore — the persistence port for runtime custom field
 * definitions. (RFC 0002 §3.1 — no schema is imposed; the optional factories
 * in `./schema/*` define the canonical row shape.)
 */

import type { CustomFieldDefinition } from "@honocube/contracts";

export interface CustomFieldDefStore {
  list(collection?: string, tenantId?: string): CustomFieldDefinition[] | Promise<CustomFieldDefinition[]>;
  get(id: string): (CustomFieldDefinition | undefined) | Promise<CustomFieldDefinition | undefined>;
  create(definition: CustomFieldDefinition): CustomFieldDefinition | Promise<CustomFieldDefinition>;
  update(
    id: string,
    updates: Partial<CustomFieldDefinition>
  ): (CustomFieldDefinition | undefined) | Promise<CustomFieldDefinition | undefined>;
  delete(id: string): boolean | Promise<boolean>;
  clear(): void | Promise<void>;
}

export function createMemoryCustomFieldDefStore(
  initialDefinitions: CustomFieldDefinition[] = []
): CustomFieldDefStore {
  const store = new Map<string, CustomFieldDefinition>();

  for (const def of initialDefinitions) {
    store.set(def.id, def);
  }

  return {
    list(collection, tenantId) {
      let items = Array.from(store.values());
      if (collection) items = items.filter((d) => d.collection === collection);
      if (tenantId) items = items.filter((d) => !d.tenantId || d.tenantId === tenantId);
      items.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
      return items;
    },
    get(id) {
      return store.get(id);
    },
    create(definition) {
      if (!definition.id) {
        definition.id = `cf_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      }
      store.set(definition.id, definition);
      return definition;
    },
    update(id, updates) {
      const existing = store.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...updates, id };
      store.set(id, updated);
      return updated;
    },
    delete(id) {
      return store.delete(id);
    },
    clear() {
      store.clear();
    },
  };
}
