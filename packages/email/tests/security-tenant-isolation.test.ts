import { describe, it, expect, vi } from "vitest";
import { createApp } from "@honocube/api";
import { tenantScope } from "@honocube/contracts";
import { createEmailPlugin } from "../src/plugin.js";
import { createMemoryEmailTemplateStore } from "../src/store.js";

/** C4 matrix for email templates. */
const templateB = {
  id: "password_reset",
  name: "Reset",
  category: "auth" as const,
  subject: "Reset for {{name}}",
  bodyHtml: "<p>secret link</p>",
  active: true,
  tenantId: "tenant-b",
};

function setup() {
  const store = createMemoryEmailTemplateStore([{ ...templateB } as any]);
  const sender = { send: vi.fn(async () => undefined) };
  const app = createApp({
    adapter: {} as any,
    getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
    plugins: [
      createEmailPlugin({ authorize: async () => true, store, sender: sender as any }),
    ],
  } as any);
  const api = app.defineApi({});
  const as = (tenant?: string) => ({
    headers: {
      "content-type": "application/json",
      ...(tenant ? { "x-tenant": tenant } : {}),
    },
  });
  return { api, as, store, sender };
}

describe("C4 email tenant isolation", () => {
  it("A cannot list/read/render/send/delete B's template; unresolved 403", async () => {
    const { api, as, sender } = setup();
    const listA = await (await api.request("/email-templates", as("tenant-a"))).json() as any;
    expect(listA.data).toHaveLength(0);
    expect((await api.request("/email-templates/password_reset", as("tenant-a"))).status).toBe(404);
    expect(
      (await api.request("/email-templates/password_reset/render", {
        method: "POST", ...as("tenant-a"), body: JSON.stringify({ data: {} }),
      })).status
    ).toBe(404);
    expect(
      (await api.request("/email-templates/password_reset/send", {
        method: "POST", ...as("tenant-a"),
        body: JSON.stringify({ to: "victim@example.com", data: {} }),
      })).status
    ).toBe(404);
    expect(sender.send).not.toHaveBeenCalled();
    expect(
      (await api.request("/email-templates/password_reset", { method: "DELETE", ...as("tenant-a") })).status
    ).toBe(404);
    expect((await api.request("/email-templates/password_reset", as("tenant-b"))).status).toBe(200);

    for (const path of ["/email-templates", "/email-templates/password_reset"]) {
      expect((await api.request(path, as())).status).toBe(403);
    }
  });

  it("upsert over B's id is 409; own upsert still works; body tenant ignored", async () => {
    const { api, as, store } = setup();
    const conflict = await api.request("/email-templates", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...templateB, subject: "phish" }),
    });
    expect(conflict.status).toBe(409);
    expect((await store.get("password_reset", tenantScope("tenant-b")))?.subject).toBe(
      "Reset for {{name}}"
    );

    const created = await api.request("/email-templates", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...templateB, id: "welcome", tenantId: "tenant-b" }),
    });
    expect(created.status).toBe(201);
    expect(((await created.json()) as any).data.tenantId).toBe("tenant-a");
    const updated = await api.request("/email-templates", {
      method: "POST",
      ...as("tenant-a"),
      body: JSON.stringify({ ...templateB, id: "welcome", subject: "Hi2" }),
    });
    expect(updated.status).toBe(201);
    expect(((await updated.json()) as any).data.subject).toBe("Hi2");
  });

  it("authorize action separates send from read", async () => {
    const store = createMemoryEmailTemplateStore([{ ...templateB, tenantId: "tenant-a" } as any]);
    const sender = { send: vi.fn(async () => undefined) };
    const app = createApp({
      adapter: {} as any,
      getContext: () => ({ tenantId: "tenant-a" }),
      plugins: [
        createEmailPlugin({
          store,
          sender: sender as any,
          authorize: async (_c: any, _ctx: any, { action }: any) => action === "read",
        }),
      ],
    } as any);
    const api = app.defineApi({});
    expect((await api.request("/email-templates/password_reset")).status).toBe(200);
    expect(
      (await api.request("/email-templates/password_reset/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ to: "x@example.com", data: {} }),
      })).status
    ).toBe(403);
    expect(sender.send).not.toHaveBeenCalled();
  });
});
