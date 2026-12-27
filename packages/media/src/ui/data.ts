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
    /** POST /media — registers an already-hosted asset by URL. */
    async registerAsset(input: RegisterMediaAssetInput): Promise<MediaAsset> {
      const res = await client.post<MediaAsset>("/media", input);
      return res.data;
    },
    /**
     * Full upload flow: request an upload slot, send the bytes
     * (presigned direct to S3/R2, or multipart to local disk), then
     * confirm so the server verifies the object and writes the row.
     * Bind MediaLibrary `onUpload` to this.
     */
    async uploadAsset(
      file: File,
      input: { collection?: string; recordId?: string; isPrivate?: boolean } = {},
      fetchImpl: typeof fetch = fetch
    ): Promise<MediaAsset> {
      const meta = {
        filename: file.name,
        mimeType: file.type || "application/octet-stream",
        size: file.size,
        ...input,
      };
      const slot = await client.post<{ storageKey: string; upload: any }>("/media/uploads", meta);
      const { storageKey, upload } = slot.data;
      if (upload.multipart) {
        const form = new FormData();
        form.set("file", file);
        for (const [k, v] of Object.entries(meta)) form.set(k, String(v));
        const res = await client.post<MediaAsset>("/media/uploads/direct", form as any);
        return res.data;
      }
      const put = await fetchImpl(upload.url, {
        method: upload.method ?? "PUT",
        headers: upload.headers,
        body: file,
      });
      if (!put.ok) throw new Error(`Upload failed (${put.status})`);
      const confirmed = await client.post<MediaAsset>("/media/uploads/confirm", {
        ...meta,
        storageKey,
      });
      return confirmed.data;
    },
    /** DELETE /media/:id — deletes the stored file and the row. */
    async deleteAsset(id: string): Promise<void> {
      await client.delete(`/media/${encodeURIComponent(id)}`);
    },
  };
}
export type MediaClient = ReturnType<typeof createMediaClient>;
