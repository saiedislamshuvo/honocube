/**
 * Storage adapters for media uploads — one contract
 * (`StorageAdapter` in @honocube/contracts), three hosts:
 *
 * - `createS3Storage` — any S3-compatible bucket (AWS S3, MinIO, …),
 *   presigned direct upload/download via SigV4 query signing. No SDK:
 *   WebCrypto + fetch, so it runs on Workers and Node alike.
 * - `createR2Storage` — Cloudflare R2 through its S3 API.
 * - `createLocalStorage` — a folder on disk for VPS / small apps.
 *   No presigning; the plugin's multipart route writes through it.
 * - `createMemoryStorage` — explicit dev/test choice.
 *
 * Access keys are developer secrets passed in from the environment;
 * Honocube never stores them.
 */

import type { StorageAdapter, StoredObjectInfo } from "@honocube/contracts";

// ---------------------------------------------------------------------------
// SigV4 helpers (WebCrypto — Workers + Node)
// ---------------------------------------------------------------------------

const enc = new TextEncoder();

async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(data));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return crypto.subtle.sign("HMAC", cryptoKey, enc.encode(data));
}

const encodeKey = (key: string) =>
  key.split("/").map((part) => encodeURIComponent(part)).join("/");

// ---------------------------------------------------------------------------
// S3 / R2
// ---------------------------------------------------------------------------

export interface S3StorageOptions {
  bucket: string;
  region: string;
  /** S3 endpoint origin. Default AWS: https://s3.<region>.amazonaws.com */
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Public base URL (CDN / public bucket / R2 public domain) for public assets. */
  publicBaseUrl?: string;
  /** Injectable for tests. */
  fetch?: typeof fetch;
  /** Injectable clock for tests. */
  now?: () => Date;
  /** Adapter name recorded on assets. Default "s3". */
  name?: string;
}

export function createS3Storage(options: S3StorageOptions): StorageAdapter {
  if (!options?.bucket || !options.accessKeyId || !options.secretAccessKey) {
    throw new Error("createS3Storage: bucket, accessKeyId and secretAccessKey are required (developer secrets from the environment).");
  }
  const region = options.region || "auto";
  const endpoint = (options.endpoint || `https://s3.${region}.amazonaws.com`).replace(/\/$/, "");
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const host = new URL(endpoint).host;

  async function signingKey(dateStamp: string): Promise<ArrayBuffer> {
    let key: ArrayBuffer | Uint8Array = enc.encode(`AWS4${options.secretAccessKey}`);
    for (const part of [dateStamp, region, "s3", "aws4_request"]) {
      key = await hmac(key, part);
    }
    return key as ArrayBuffer;
  }

  /** SigV4 query-presigned URL for one method + key. */
  async function presign(method: "PUT" | "GET", key: string, expiresInSeconds: number, contentType?: string): Promise<string> {
    const date = now();
    const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const params = new URLSearchParams({
      "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
      "X-Amz-Credential": `${options.accessKeyId}/${scope}`,
      "X-Amz-Date": amzDate,
      "X-Amz-Expires": String(expiresInSeconds),
      "X-Amz-SignedHeaders": contentType ? "content-type;host" : "host",
    });
    const canonicalHeaders = contentType
      ? `content-type:${contentType}\nhost:${host}\n`
      : `host:${host}\n`;
    const canonicalRequest = [
      method,
      `/${options.bucket}/${encodeKey(key)}`,
      [...params.entries()].sort().map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&"),
      canonicalHeaders,
      contentType ? "content-type;host" : "host",
      "UNSIGNED-PAYLOAD",
    ].join("\n");
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
    const signature = [...new Uint8Array(await hmac(await signingKey(dateStamp), stringToSign))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    params.set("X-Amz-Signature", signature);
    return `${endpoint}/${options.bucket}/${encodeKey(key)}?${params.toString()}`;
  }

  /** Header-signed request for HEAD/DELETE/PUT from the server. */
  async function signedRequest(method: string, key: string, body?: Uint8Array, contentType?: string): Promise<Response> {
    const date = now();
    const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const scope = `${dateStamp}/${region}/s3/aws4_request`;
    const payloadHash = "UNSIGNED-PAYLOAD";
    const headers: Record<string, string> = {
      host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
    };
    if (contentType) headers["content-type"] = contentType;
    const signedHeaders = Object.keys(headers).sort().join(";");
    const canonicalRequest = [
      method,
      `/${options.bucket}/${encodeKey(key)}`,
      "",
      Object.keys(headers).sort().map((k) => `${k}:${headers[k]}\n`).join(""),
      signedHeaders,
      payloadHash,
    ].join("\n");
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonicalRequest)].join("\n");
    const signature = [...new Uint8Array(await hmac(await signingKey(dateStamp), stringToSign))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return doFetch(`${endpoint}/${options.bucket}/${encodeKey(key)}`, {
      method,
      headers: {
        ...headers,
        authorization: `AWS4-HMAC-SHA256 Credential=${options.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
      body: body as BodyInit | undefined,
    });
  }

  return {
    name: options.name ?? "s3",
    async createUploadUrl({ key, contentType, expiresInSeconds = 900 }) {
      return {
        url: await presign("PUT", key, expiresInSeconds, contentType),
        method: "PUT" as const,
        headers: { "content-type": contentType },
        expiresAt: new Date(now().getTime() + expiresInSeconds * 1000).toISOString(),
      };
    },
    async putObject({ key, body, contentType }) {
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
      const res = await signedRequest("PUT", key, bytes, contentType);
      if (!res.ok) throw new Error(`Storage PUT failed (${res.status}) for ${key}`);
      return { key, size: bytes.byteLength, contentType };
    },
    async headObject(key) {
      const res = await signedRequest("HEAD", key);
      if (res.status === 404) return undefined;
      if (!res.ok) throw new Error(`Storage HEAD failed (${res.status}) for ${key}`);
      return {
        key,
        size: Number(res.headers.get("content-length") ?? 0),
        contentType: res.headers.get("content-type") ?? undefined,
        etag: res.headers.get("etag") ?? undefined,
      };
    },
    async deleteObject(key) {
      const res = await signedRequest("DELETE", key);
      if (!res.ok && res.status !== 404) {
        throw new Error(`Storage DELETE failed (${res.status}) for ${key}`);
      }
    },
    async createDownloadUrl({ key, expiresInSeconds = 900 }) {
      return presign("GET", key, expiresInSeconds);
    },
    publicUrl(key) {
      return options.publicBaseUrl
        ? `${options.publicBaseUrl.replace(/\/$/, "")}/${encodeKey(key)}`
        : undefined;
    },
  };
}

export interface R2StorageOptions extends Omit<S3StorageOptions, "endpoint" | "region" | "name"> {
  /** Cloudflare account id — builds the R2 S3 endpoint. */
  accountId: string;
}

/** Cloudflare R2 through its S3-compatible API (region "auto"). */
export function createR2Storage(options: R2StorageOptions): StorageAdapter {
  if (!options?.accountId) throw new Error("createR2Storage: accountId is required.");
  return createS3Storage({
    ...options,
    name: "r2",
    region: "auto",
    endpoint: `https://${options.accountId}.r2.cloudflarestorage.com`,
  });
}

// ---------------------------------------------------------------------------
// Local disk (VPS / small apps)
// ---------------------------------------------------------------------------

export interface LocalStorageOptions {
  /** Folder uploads live in, e.g. "./uploads". Created on first write. */
  root: string;
  /** Public base URL the folder is served from, for public assets. */
  publicBaseUrl?: string;
}

export function createLocalStorage(options: LocalStorageOptions): StorageAdapter {
  if (!options?.root) throw new Error("createLocalStorage: root folder is required.");
  const resolve = async (key: string) => {
    const path = await import("node:path");
    const root = path.resolve(options.root);
    const full = path.resolve(root, key);
    if (full !== root && !full.startsWith(root + path.sep)) {
      throw new Error(`Storage key escapes the upload root: ${key}`);
    }
    return full;
  };
  return {
    name: "local",
    async putObject({ key, body, contentType }) {
      const fs = await import("node:fs/promises");
      const path = await import("node:path");
      const full = await resolve(key);
      await fs.mkdir(path.dirname(full), { recursive: true });
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
      await fs.writeFile(full, bytes);
      return { key, size: bytes.byteLength, contentType };
    },
    async headObject(key) {
      const fs = await import("node:fs/promises");
      try {
        const stat = await fs.stat(await resolve(key));
        return { key, size: stat.size };
      } catch {
        return undefined;
      }
    },
    async getObject(key) {
      const fs = await import("node:fs/promises");
      try {
        return { body: new Uint8Array(await fs.readFile(await resolve(key))) };
      } catch {
        return undefined;
      }
    },
    async deleteObject(key) {
      const fs = await import("node:fs/promises");
      await fs.rm(await resolve(key), { force: true });
    },
    publicUrl(key) {
      return options.publicBaseUrl
        ? `${options.publicBaseUrl.replace(/\/$/, "")}/${encodeKey(key)}`
        : undefined;
    },
  };
}

// ---------------------------------------------------------------------------
// Memory (explicit dev/test)
// ---------------------------------------------------------------------------

export function createMemoryStorage(): StorageAdapter & { objects: Map<string, { body: Uint8Array; contentType: string }> } {
  const objects = new Map<string, { body: Uint8Array; contentType: string }>();
  return {
    name: "memory",
    objects,
    async putObject({ key, body, contentType }) {
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
      objects.set(key, { body: bytes, contentType });
      return { key, size: bytes.byteLength, contentType };
    },
    async headObject(key): Promise<StoredObjectInfo | undefined> {
      const found = objects.get(key);
      return found ? { key, size: found.body.byteLength, contentType: found.contentType } : undefined;
    },
    async getObject(key) {
      const found = objects.get(key);
      return found ? { body: found.body, contentType: found.contentType } : undefined;
    },
    async deleteObject(key) {
      objects.delete(key);
    },
  };
}
