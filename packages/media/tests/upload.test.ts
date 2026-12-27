import { describe, it, expect } from "vitest";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "@honocube/api";
import { createMediaPlugin } from "../src/plugin.js";
import { createMemoryMediaAssetStore } from "../src/store.js";
import { createS3Storage, createR2Storage, createLocalStorage, createMemoryStorage } from "../src/storage.js";

function setup(storage: any, extra: any = {}) {
  const store = createMemoryMediaAssetStore();
  const app = createApp({
    adapter: {} as any,
    getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
    plugins: [createMediaPlugin({ authorize: async () => true, store, storage, ...extra })],
  } as any);
  return { api: app.defineApi({}), store };
}
const as = (tenant: string) => ({
  headers: { "content-type": "application/json", "x-tenant": tenant },
});

describe("media upload flow", () => {
  it("presigned flow: request -> PUT -> confirm verifies object, tenant prefix enforced", async () => {
    const objects = new Map<string, { size: number; type: string }>();
    const storage = {
      name: "fake-s3",
      async createUploadUrl({ key }: any) {
        return { url: `https://storage.test/${key}`, method: "PUT", headers: {}, expiresAt: "" };
      },
      async headObject(key: string) {
        const found = objects.get(key);
        return found ? { key, size: found.size, contentType: found.type } : undefined;
      },
      async deleteObject(key: string) { objects.delete(key); },
      async createDownloadUrl({ key }: any) { return `https://storage.test/${key}?signed=1`; },
      publicUrl(key: string) { return `https://cdn.test/${key}`; },
    };
    const { api } = setup(storage);
    const slot = await (await api.request("/media/uploads", {
      method: "POST", ...as("tenant-a"),
      body: JSON.stringify({ filename: "photo.jpg", mimeType: "image/jpeg", size: 5 }),
    })).json() as any;
    expect(slot.data.storageKey.startsWith("tenant-a/")).toBe(true);
    expect(slot.data.upload.method).toBe("PUT");

    // Confirm before upload: 404, no row.
    const early = await api.request("/media/uploads/confirm", {
      method: "POST", ...as("tenant-a"),
      body: JSON.stringify({ filename: "photo.jpg", mimeType: "image/jpeg", size: 5, storageKey: slot.data.storageKey }),
    });
    expect(early.status).toBe(404);

    objects.set(slot.data.storageKey, { size: 5, type: "image/jpeg" });
    // Cross-tenant confirm refused.
    const cross = await api.request("/media/uploads/confirm", {
      method: "POST", ...as("tenant-b"),
      body: JSON.stringify({ filename: "photo.jpg", mimeType: "image/jpeg", size: 5, storageKey: slot.data.storageKey }),
    });
    expect(cross.status).toBe(403);
    // Size mismatch refused.
    const mismatch = await api.request("/media/uploads/confirm", {
      method: "POST", ...as("tenant-a"),
      body: JSON.stringify({ filename: "photo.jpg", mimeType: "image/jpeg", size: 9, storageKey: slot.data.storageKey }),
    });
    expect(mismatch.status).toBe(400);

    const confirmed = await api.request("/media/uploads/confirm", {
      method: "POST", ...as("tenant-a"),
      body: JSON.stringify({ filename: "photo.jpg", mimeType: "image/jpeg", size: 5, storageKey: slot.data.storageKey, isPrivate: true }),
    });
    expect(confirmed.status).toBe(201);
    const asset = ((await confirmed.json()) as any).data;
    expect(asset.isPrivate).toBe(true);
    expect(asset.url).toBe(`/media/${asset.id}/download`);

    const download = await api.request(`/media/${asset.id}/download`, as("tenant-a"));
    expect(download.status).toBe(302);
    expect(download.headers.get("location")).toContain("signed=1");
    expect((await api.request(`/media/${asset.id}/download`, as("tenant-b"))).status).toBe(404);

    const del = await api.request(`/media/${asset.id}`, { method: "DELETE", ...as("tenant-a") });
    expect(del.status).toBe(200);
    expect(objects.size).toBe(0);
  });

  it("validates type and size; no storage = 501", async () => {
    const { api } = setup(createMemoryStorage(), { upload: { maxSizeBytes: 10 } });
    const badType = await api.request("/media/uploads", {
      method: "POST", ...as("t1"),
      body: JSON.stringify({ filename: "x.exe", mimeType: "application/x-msdownload", size: 5 }),
    });
    expect(badType.status).toBe(400);
    const tooBig = await api.request("/media/uploads", {
      method: "POST", ...as("t1"),
      body: JSON.stringify({ filename: "x.jpg", mimeType: "image/jpeg", size: 11 }),
    });
    expect(tooBig.status).toBe(400);

    const noStorage = setup(undefined);
    const res = await noStorage.api.request("/media/uploads", {
      method: "POST", ...as("t1"),
      body: JSON.stringify({ filename: "x.jpg", mimeType: "image/jpeg", size: 5 }),
    });
    expect(res.status).toBe(501);
  });

  it("local disk: multipart upload, private download streams, delete removes file", async () => {
    const root = await mkdtemp(join(tmpdir(), "honocube-media-"));
    const { api } = setup(createLocalStorage({ root }));
    const form = new FormData();
    form.set("file", new File(["hello"], "note.txt", { type: "text/plain" }));
    form.set("isPrivate", "true");
    const created = await api.request("/media/uploads/direct", {
      method: "POST", headers: { "x-tenant": "tenant-a" }, body: form,
    });
    expect(created.status).toBe(201);
    const asset = ((await created.json()) as any).data;
    expect(await readFile(join(root, asset.storageKey), "utf8")).toBe("hello");

    const download = await api.request(`/media/${asset.id}/download`, as("tenant-a"));
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("hello");

    await api.request(`/media/${asset.id}`, { method: "DELETE", ...as("tenant-a") });
    await expect(readFile(join(root, asset.storageKey), "utf8")).rejects.toThrow();
  });

  it("delete failure keeps the row (no silent orphan)", async () => {
    const storage = createMemoryStorage();
    await storage.putObject({ key: "tenant-a/x.jpg", body: new Uint8Array(3), contentType: "image/jpeg" });
    const failing = { ...storage, async deleteObject() { throw new Error("bucket down"); } };
    const { api, store } = setup(failing);
    const { tenantScope } = await import("@honocube/contracts");
    await store.create({
      id: "m1", filename: "x.jpg", mimeType: "image/jpeg", size: 3,
      url: "/media/m1/download", storageKey: "tenant-a/x.jpg", tenantId: "tenant-a",
    }, tenantScope("tenant-a"));
    const res = await api.request("/media/m1", { method: "DELETE", ...as("tenant-a") });
    expect(res.status).toBe(502);
    expect(await store.get("m1", tenantScope("tenant-a"))).toBeDefined();
  });

  it("S3 adapter presigns SigV4 and HEAD/DELETE go through fetch; R2 endpoint built", async () => {
    const calls: any[] = [];
    const fakeFetch = async (url: string, init: any) => {
      calls.push({ url, init });
      if (init.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "content-length": "5", "content-type": "image/jpeg" } });
      }
      return new Response(null, { status: 204 });
    };
    const s3 = createS3Storage({
      bucket: "b", region: "us-east-1", accessKeyId: "AK", secretAccessKey: "SK",
      publicBaseUrl: "https://cdn.test", fetch: fakeFetch as any,
      now: () => new Date("2026-12-27T00:00:00Z"),
    });
    const upload = await s3.createUploadUrl!({ key: "tenant-a/x y.jpg", contentType: "image/jpeg", size: 5 });
    expect(upload.url).toContain("https://s3.us-east-1.amazonaws.com/b/tenant-a/x%20y.jpg");
    expect(upload.url).toContain("X-Amz-Algorithm=AWS4-HMAC-SHA256");
    expect(upload.url).toContain("X-Amz-Signature=");
    expect(s3.publicUrl!("tenant-a/x.jpg")).toBe("https://cdn.test/tenant-a/x.jpg");
    expect((await s3.headObject("tenant-a/x.jpg"))?.size).toBe(5);
    await s3.deleteObject("tenant-a/x.jpg");
    expect(calls.map((c) => c.init.method)).toEqual(["HEAD", "DELETE"]);
    expect(calls[0].init.headers.authorization).toContain("AWS4-HMAC-SHA256 Credential=AK/");

    const r2 = createR2Storage({ accountId: "acc1", bucket: "b", accessKeyId: "AK", secretAccessKey: "SK" });
    const r2Upload = await r2.createUploadUrl!({ key: "k.jpg", contentType: "image/jpeg", size: 1 });
    expect(r2Upload.url).toContain("https://acc1.r2.cloudflarestorage.com/b/k.jpg");
    expect(r2.name).toBe("r2");
  });
});
