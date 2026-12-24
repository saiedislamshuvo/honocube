/**
 * Data layer for the metadata plugin screens, wired to the plugin's real
 * HTTP routes. Screens stay controlled (props in, callbacks out); pass
 * these functions as the callbacks, e.g.
 * `onSaveRule={client.saveRule}`. The host owns auth/tenant headers via
 * the shared ApiClient from @honocube/core.
 */
import type { ApiClient } from "@honocube/core";

import type { MetadataFieldDefinition } from "@honocube/core";

export function createMetadataClient(client: ApiClient) {
  return {
    /** GET /metadata/definitions?resource= — feeds MetadataManagerDialog `metadata`. */
    async listDefinitions(resource: string): Promise<MetadataFieldDefinition[]> {
      const res = await client.get<MetadataFieldDefinition[]>("/metadata/definitions", { resource });
      return res.data ?? [];
    },
    /** POST /metadata/definitions (new) or PUT /metadata/definitions/:id (existing) — matches `onSaveField` when bound with the known ids. */
    async saveField(resource: string, field: MetadataFieldDefinition, existingIds?: ReadonlySet<string>): Promise<MetadataFieldDefinition> {
      const body = { ...field, resource };
      if (field.id && existingIds?.has(field.id)) {
        const res = await client.put<MetadataFieldDefinition>(`/metadata/definitions/${encodeURIComponent(field.id)}`, body);
        return res.data;
      }
      const res = await client.post<MetadataFieldDefinition>("/metadata/definitions", body);
      return res.data;
    },
    /** DELETE /metadata/definitions/:id — matches `onDeleteField`. */
    async deleteField(id: string): Promise<void> {
      await client.delete(`/metadata/definitions/${encodeURIComponent(id)}`);
    },
  };
}
export type MetadataClient = ReturnType<typeof createMetadataClient>;
