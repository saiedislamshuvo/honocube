/**
 * Storage adapter contract — one API for object storage (S3, Cloudflare
 * R2) and local disk. The media package ships the adapters; a developer
 * may implement this port for any other host. Secrets (access keys)
 * stay in the developer's environment — adapters receive them, Honocube
 * never stores them.
 *
 * Uploads are presigned direct-to-storage when the adapter supports it
 * (`createUploadUrl`); adapters without presigning (local disk) accept
 * bytes through `putObject` and the plugin exposes a multipart route.
 * `headObject` is how the plugin verifies an upload actually landed
 * before it writes the media row.
 */

export interface StoredObjectInfo {
  key: string;
  size: number;
  contentType?: string;
  etag?: string;
}

export interface PresignedUpload {
  url: string;
  method: "PUT";
  headers: Record<string, string>;
  expiresAt: string;
}

export interface StorageAdapter {
  /** Stable provider name, e.g. "s3", "r2", "local", "memory". */
  name: string;
  /** Presigned direct upload URL, when the host supports it. */
  createUploadUrl?(input: {
    key: string;
    contentType: string;
    size: number;
    expiresInSeconds?: number;
  }): Promise<PresignedUpload>;
  /** Store bytes server-side (local disk, or small files anywhere). */
  putObject?(input: {
    key: string;
    body: Uint8Array | ArrayBuffer;
    contentType: string;
  }): Promise<StoredObjectInfo>;
  /** Object metadata, or undefined when the object does not exist. */
  headObject(key: string): Promise<StoredObjectInfo | undefined>;
  /** Read bytes back (local disk private downloads). */
  getObject?(key: string): Promise<{ body: Uint8Array; contentType?: string } | undefined>;
  /** Remove the object. Must tolerate an already-missing object. */
  deleteObject(key: string): Promise<void>;
  /** Signed, expiring download URL for private objects. */
  createDownloadUrl?(input: { key: string; expiresInSeconds?: number }): Promise<string>;
  /** Stable public URL for public objects, when the host serves them. */
  publicUrl?(key: string): string | undefined;
}
