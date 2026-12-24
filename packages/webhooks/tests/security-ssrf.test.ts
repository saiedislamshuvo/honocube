import { describe, it, expect, vi } from "vitest";
import { createApp } from "@honocube/api";
import type { OutboxRecord } from "@honocube/contracts";
import { dispatchSingleWebhook } from "../src/pipeline.js";
import { createWebhookPlugin } from "../src/plugin.js";
import {
  createMemoryOutboxStore,
  createMemoryDeliveryStore,
  createMemoryWebhookEndpointStore,
} from "../src/store.js";
import { createWebhookManager } from "../src/manager.js";
import { createTestDb } from "./fixtures.js";

const record = (): OutboxRecord => ({
  id: "ob1",
  resource: "orders",
  recordId: 7,
  event: "create",
  payload: { id: 7 },
  status: "pending",
  attempts: 0,
  createdAt: new Date().toISOString(),
});

describe("C3 webhook SSRF", () => {
  it("never fetches metadata/private/http destinations by default", async () => {
    const fetchFn = vi.fn(async () => new Response("secret"));
    for (const url of [
      "https://169.254.169.254/latest/meta-data/",
      "http://169.254.169.254/latest/meta-data/",
      "https://127.0.0.1/admin",
      "https://10.0.0.5/internal",
      "https://[::1]/admin",
      "https://localhost/admin",
      "http://hooks.example.com/hook",
    ]) {
      const delivery = await dispatchSingleWebhook(
        { url, secret: "s" },
        record(),
        { fetchFn: fetchFn as any }
      );
      expect(delivery.statusCode, url).toBeNull();
      expect(delivery.error, url).toContain("Blocked outbound webhook URL");
      expect(delivery.responseBody, url).toBeNull();
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("reserved headers cannot override the signature", async () => {
    const fetchFn = vi.fn(async () => new Response("ok", { status: 200 }));
    await dispatchSingleWebhook(
      {
        url: "https://hooks.example.com/hook",
        secret: "real-secret",
        headers: {
          "X-Honocube-Signature": "forged",
          "x-honocube-event": "forged.event",
          Host: "169.254.169.254",
          "Content-Length": "0",
          "Content-Type": "text/plain",
          "X-Custom": "kept",
        },
      },
      record(),
      { fetchFn: fetchFn as any }
    );
    const headers = new Headers((fetchFn.mock.calls[0] as any[])[1].headers);
    expect(headers.get("x-honocube-signature")).toMatch(/^t=\d+,v1=[0-9a-f]+$/);
    expect(headers.get("x-honocube-signature")).not.toBe("forged");
    expect(headers.get("x-honocube-event")).toBe("create");
    expect(headers.get("host")).toBeNull();
    expect(headers.get("content-length")).toBeNull();
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("x-custom")).toBe("kept");
  });

  it("caps the stored response body and keeps it out of the error", async () => {
    const fetchFn = vi.fn(async () => new Response("y".repeat(50_000), { status: 500, statusText: "Boom" }));
    const delivery = await dispatchSingleWebhook(
      { url: "https://hooks.example.com/hook", secret: "s" },
      record(),
      { fetchFn: fetchFn as any, outbound: { maxResponseBodyBytes: 64 } }
    );
    expect(delivery.responseBody).toHaveLength(64);
    expect(delivery.error).toBe("HTTP 500: Boom");
  });

  it("times out a hanging receiver", async () => {
    const fetchFn = vi.fn((_url: string, init: any) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      })
    );
    const delivery = await dispatchSingleWebhook(
      { url: "https://hooks.example.com/hook", secret: "s" },
      record(),
      { fetchFn: fetchFn as any, outbound: { timeoutMs: 20 } }
    );
    expect(delivery.statusCode).toBeNull();
    expect(delivery.error).toMatch(/timed out/);
  });

  it("re-validates redirects: public -> metadata is blocked", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(null, { status: 307, headers: { location: "https://169.254.169.254/" } })
    );
    const delivery = await dispatchSingleWebhook(
      { url: "https://hooks.example.com/hook", secret: "s" },
      record(),
      { fetchFn: fetchFn as any }
    );
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(delivery.error).toContain("Blocked outbound webhook URL");
  });

  it("operator opt-ins work: allowHttp + allowPrivateHosts + allowlist", async () => {
    const fetchFn = vi.fn(async () => new Response("ok", { status: 200 }));
    const delivery = await dispatchSingleWebhook(
      { url: "http://127.0.0.1:9999/hook", secret: "s" },
      record(),
      { fetchFn: fetchFn as any, outbound: { allowHttp: true, allowPrivateHosts: true } }
    );
    expect(delivery.statusCode).toBe(200);

    const blocked = await dispatchSingleWebhook(
      { url: "https://other.example.com/hook", secret: "s" },
      record(),
      { fetchFn: fetchFn as any, outbound: { allowedHosts: ["hooks.example.com"] } }
    );
    expect(blocked.error).toContain("HOST_NOT_ALLOWED");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("plugin validates at registration and on the test endpoint", async () => {
    const { adapter } = await createTestDb();
    const fetchFn = vi.fn(async () => new Response("ok", { status: 200 }));
    const app = createApp({
      adapter,
      plugins: [createWebhookPlugin({ public: true, tenancy: { mode: "single" }, endpointStore: createMemoryWebhookEndpointStore(), outboxStore: createMemoryOutboxStore(), deliveryStore: createMemoryDeliveryStore(), fetchFn: fetchFn as any })],
    });
    const api = app.defineApi({});

    const register = await api.request("/webhooks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://169.254.169.254/", secret: "s" }),
    });
    expect(register.status).toBe(400);
    expect(((await register.json()) as any).code).toBe("OUTBOUND_URL_BLOCKED");

    const test = await api.request("/webhooks/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "http://127.0.0.1/admin", secret: "s" }),
    });
    expect(test.status).toBe(400);
    expect(fetchFn).not.toHaveBeenCalled();

    const ok = await api.request("/webhooks", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: "https://hooks.example.com/hook", secret: "s" }),
    });
    expect(ok.status).toBe(201);
  });

  it("manager validates registration/update and static endpoints fail fast", () => {
    expect(() =>
      createWebhookManager({
        initialEndpoints: [{ id: "x", url: "https://127.0.0.1/", secret: "s", enabled: true }],
      })
    ).toThrowError(expect.objectContaining({ code: "OUTBOUND_URL_BLOCKED" }));

    const manager = createWebhookManager({ tenancy: { mode: "single" } });
    expect(() =>
      manager.registerEndpoint({ id: "a", url: "http://hooks.example.com/", secret: "s", enabled: true })
    ).toThrowError(expect.objectContaining({ reason: "SCHEME_NOT_ALLOWED" }));
    manager.registerEndpoint({ id: "a", url: "https://hooks.example.com/", secret: "s", enabled: true });
    expect(() => manager.updateEndpoint("a", { url: "https://10.0.0.1/" }))
      .toThrowError(expect.objectContaining({ reason: "PRIVATE_HOST" }));
  });
});
