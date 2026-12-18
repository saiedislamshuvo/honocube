import { describe, it, expect } from "vitest";
import { createApp } from "@honocube/api";
import { tenantScope } from "@honocube/contracts";
import { createMediaPlugin } from "../src/plugin.js";
import { createMemoryMediaAssetStore, assertSafeMediaUrl } from "../src/store.js";

/** C4 matrix for media, incl. script-bearing URL rejection. */
function setup() {
  const store = createMemoryMediaAssetStore([
    {
      id: "medB",
      filename: "b.jpg",
      mimeType: "image/jpeg",
      size: 5,
      url: "/u/b.jpg",
      tenantId: "tenant-b",
    },
  ]);
  const app = createApp({
    adapter: {} as any,
    getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
    plugins: [createMediaPlugin({ authorize: async () => true, store })],
  } as any);
  const api = app.defineApi({});
  const as = (tenant?: string) => ({
    headers: {
      "content-type": "application/json",
      ...(tenant ? { "x-tenant": tenant } : {}),
    },
  });
  return { api, as, store };
}

describe("C4 media tenant isolation", () => {
  it("A cannot list/read/delete B's asset; unresolved 403; id reuse 409", async () => {
    const { api, as, store } = setup();
    const listA = await (await api.request("/media", as("tenant-a"))).json() as any;
    expect(listA.data).toHaveLength(0);
    expect((await api.request("/media/medB", as("tenant-a"))).status).toBe(404);
    expect(
      (await api.request("/media/medB", { method: "DELETE", ...as("tenant-a") })).status
    ).toBe(404);
    expect((await api.request("/media/medB", as("tenant-b"))).status).toBe(200);
    for (const path of ["/media", "/media/medB"]) {
      expect((await api.request(path, as())).status).toBe(403);
    }

    const conflict = await api.request("/media", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ id: "medB", filename: "x.jpg", url: "/u/x.jpg" }),
    });
    expect(conflict.status).toBe(409);
    expect((await store.get("medB", tenantScope("tenant-b")))?.url).toBe("/u/b.jpg");

    const created = await api.request("/media", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ id: "medA", filename: "a.jpg", url: "/u/a.jpg", tenantId: "tenant-b" }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).data.tenantId).toBe("tenant-a");
  });

  it("rejects javascript:/data:text/html URLs (incl. obfuscated)", async () => {
    const { api, as } = setup();
    for (const url of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "  javascript:alert(1)",
      "java\tscript:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,<script>alert(1)</script>",
      "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
      "data:application/xhtml+xml,<html/>",
    ]) {
      const res = await api.request("/media", {
        method: "POST",
        ...as("tenant-a"),
        body: JSON.stringify({ filename: "x.html", url }),
      });
      expect(res.status, url).toBe(400);
      expect(() => assertSafeMediaUrl(url)).toThrow();
    }
    for (const url of ["/u/a.jpg", "https://cdn.test/a.jpg", "data:image/png;base64,iVBORw0KGgo="]) {
      expect(() => assertSafeMediaUrl(url)).not.toThrow();
    }
  });
});
