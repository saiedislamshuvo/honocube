import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
import { describe, it, expect, vi } from "vitest";
import { createApp } from "@honocube/api";
import {
  createEmailPlugin,
  createMemoryEmailTemplateStore,
  extractTokens,
  validateTemplateSyntax,
  renderEmailTemplate,
  DEFAULT_EMAIL_TEMPLATES,
} from "../src/index.js";

const template = {
  id: "welcome",
  category: "transactional" as const,
  subject: "Welcome {{name}}",
  bodyHtml: "<p>Hello {{name}}, order {{order.id}}</p>",
  bodyText: "Hello {{name}}",
};

describe("createEmailPlugin — engine, store, routes (Issue #254)", () => {
  it("renders templates with nested tokens (pure engine)", () => {
    expect(extractTokens("Hi {{name}} and {{order.id}}").sort()).toEqual(["name", "order.id"]);
    expect(validateTemplateSyntax("Hi {{name}}").valid).toBe(true);
    const rendered = renderEmailTemplate(template as any, { name: "Ada", order: { id: 9 } }, {} as any);
    expect(rendered.subject).toBe("Welcome Ada");
    expect(rendered.html).toContain("order 9");
    expect(rendered.missingTokens).toEqual([]);
    expect(DEFAULT_EMAIL_TEMPLATES.length).toBeGreaterThan(0);
  });

  it("mode 1+4: memory and custom EmailTemplateStore ports", async () => {
    const store = createMemoryEmailTemplateStore([template as any]);
    expect(await store.list(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
    expect(await store.get("welcome", SYSTEM_TENANT_SCOPE)).toBeDefined();
    await store.upsert({ ...template, subject: "Hi" } as any);
    expect((await store.get("welcome", SYSTEM_TENANT_SCOPE))!.subject).toBe("Hi");
    expect(await store.delete("welcome", SYSTEM_TENANT_SCOPE)).toBe(true);
  });

  it("serves /email-templates routes and refuses to send without an EmailPort (501)", async () => {
    const app = createApp({
      adapter: {} as any,
      plugins: [createEmailPlugin({ public: true, tenancy: { mode: "single" }, store: createMemoryEmailTemplateStore([template as any]) })],
    });
    const api = app.defineApi({});

    const list = await api.request("/email-templates");
    expect(((await list.json()) as any).data).toHaveLength(1);

    const render = await api.request("/email-templates/welcome/render", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: { name: "Ada" } }),
    });
    expect(((await render.json()) as any).data.subject).toBe("Welcome Ada");

    // No sender configured → honest 501, not a fake send
    const send = await api.request("/email-templates/welcome/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: "a@b.test", data: { name: "Ada" } }),
    });
    expect(send.status).toBe(501);

    // With a sender adapter → real call
    const sender = vi.fn(async () => {});
    const app2 = createApp({
      adapter: {} as any,
      plugins: [
        createEmailPlugin({ public: true, tenancy: { mode: "single" }, store: createMemoryEmailTemplateStore([template as any]),
          sender: { send: sender as any },
        }),
      ],
    });
    const send2 = await app2.defineApi({}).request("/email-templates/welcome/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to: "a@b.test", data: { name: "Ada" } }),
    });
    expect(send2.status).toBe(200);
    expect(sender).toHaveBeenCalledTimes(1);

    const denyApp = createApp({
      adapter: {} as any,
      plugins: [createEmailPlugin({ public: true, tenancy: { mode: "single" }, authorize: async () => false, store: createMemoryEmailTemplateStore() })],
    });
    expect((await denyApp.defineApi({}).request("/email-templates")).status).toBe(403);
  });

  it("registers nothing when no plugin is passed (Tier-1 boots clean)", async () => {
    const app = createApp({ adapter: {} as any });
    expect((await app.defineApi({}).request("/email-templates")).status).toBe(404);
  });
});
