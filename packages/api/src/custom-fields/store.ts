// Custom-field contracts and the pure validator live in @honocube/contracts
// (RFC 0003 Phase 2.1); re-exported so the public @honocube/api surface is
// unchanged.
import type {
  CustomFieldType,
  CustomFieldDefinition,
  CustomFieldsStore,
} from "@honocube/contracts";

export type {
  CustomFieldType,
  CustomFieldDefinition,
  CustomFieldsStore,
} from "@honocube/contracts";

export { validateCustomFields } from "@honocube/contracts";

/**
 * Creates an in-memory storage manager for runtime custom field definitions.
 */
export function createCustomFieldsStore(
  initialDefinitions: CustomFieldDefinition[] = []
): CustomFieldsStore {
  const store = new Map<string, CustomFieldDefinition>();

  for (const def of initialDefinitions) {
    store.set(def.id, def);
  }

  return {
    list(collection, tenantId) {
      let items = Array.from(store.values());

      if (collection) {
        items = items.filter((d) => d.collection === collection);
      }

      if (tenantId) {
        items = items.filter((d) => !d.tenantId || d.tenantId === tenantId);
      }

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
      const updated = { ...existing, ...updates };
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
