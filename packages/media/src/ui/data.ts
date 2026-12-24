/**
 * Data layer for the media plugin screens, wired to the plugin's real
 * HTTP routes. Screens stay controlled (props in, callbacks out); pass
 * these functions as the callbacks, e.g.
 * `onSaveRule={client.saveRule}`. The host owns auth/tenant headers via
 * the shared ApiClient from @honocube/core.
 */
import type { ApiClient } from "@honocube/core";

import type { MediaAsset } from "@honocube/core";

export interface RegisterMediaAssetInput {
  filename: string;
  url: string;
  mimeType?: string;
  size?: number;
  collection?: string;
  recordId?: string;
  [key: string]: unknown;
}

export function createMediaClient(client: ApiClient) {
  return {
    /** GET /media — feeds MediaLibrary `assets`. */
    async listAssets(filter: { collection?: string; recordId?: string } = {}): Promise<MediaAsset[]> {
      const res = await client.get<MediaAsset[]>("/media", { ...filter });
      return res.data ?? [];
    },
    /**
     * POST /media — registers an already-hosted asset by URL. The plugin
     * deliberately takes no binary upload; the host uploads bytes to its
     * own storage first, then registers the URL here. Bind MediaLibrary
     * `onUpload` to that host flow; without it the library shows no
     * upload affordance instead of faking local blob assets.
     */
    async registerAsset(input: RegisterMediaAssetInput): Promise<MediaAsset> {
      const res = await client.post<MediaAsset>("/media", input);
      return res.data;
    },
    /** DELETE /media/:id — matches MediaLibrary `onDelete` when bound by id. */
    async deleteAsset(id: string): Promise<void> {
      await client.delete(`/media/${encodeURIComponent(id)}`);
    },
  };
}
export type MediaClient = ReturnType<typeof createMediaClient>;
