import { describe, it, expect } from "vitest";
import { defineApi } from "../../src/core/factory.js";

/**
 * Every framework-admin route answers to the feature's `authorize` hook when
 * one is configured (RFC 0003 Phase 1.9). Before this, /audit-logs,
 * /notifications*, /custom-fields*, /automations* and /webhooks* were reachable
 * by anyone — including POST /audit-logs (audit injection) and
 * POST /audit-logs/clear (audit destruction).
 */
describe("Admin routes run the feature authorize hook (Issue #220)", () => {
  const deny = async () => false;
  const allow = async () => true;

  const postJson = (path: string, body: Record<string, unknown> = {}) =>
    ({
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }) as RequestInit;

  it("guards the audit-log routes, including injection and clearing", async () => {
    const app = defineApi({} as any, {
      audit: { authorize: deny },
    } as any);

    for (const [path, init] of [
      ["/audit-logs", postJson("/audit-logs", { action: "create" })],
      ["/audit-logs/clear", postJson("/audit-logs/clear")],
      ["/audit-logs", { method: "GET" } as RequestInit],
    ] as const) {
      const res = await app.request(path, init as any);
      expect(res.status, `${path} must be guarded`).toBe(403);
    }
  });

  it("guards the notification and notification-rules routes", async () => {
    const app = defineApi({} as any, {
      notifications: { enabled: true, authorize: deny },
    } as any);

    const list = await app.request("/notifications");
    expect(list.status).toBe(403);
    const addRule = await app.request("/notification-rules", postJson("/notification-rules", {}));
    expect(addRule.status).toBe(403);
  });

  it("guards the custom-fields routes", async () => {
    const app = defineApi({} as any, {
      customFields: { enabled: true, authorize: deny },
    } as any);

    const list = await app.request("/custom-fields");
    expect(list.status).toBe(403);
    const create = await app.request("/custom-fields", postJson("/custom-fields", {}));
    expect(create.status).toBe(403);
  });

  it("guards the automation routes", async () => {
    const app = defineApi({} as any, {
      automation: { enabled: true, authorize: deny },
    } as any);

    const list = await app.request("/automations");
    expect(list.status).toBe(403);
    const logs = await app.request("/automations/logs");
    expect(logs.status).toBe(403);
  });

  it("guards the webhook routes", async () => {
    const app = defineApi({} as any, {
      webhooks: { authorize: deny },
    } as any);

    const list = await app.request("/webhooks");
    expect(list.status).toBe(403);
    const deliveries = await app.request("/webhooks/deliveries");
    expect(deliveries.status).toBe(403);
  });

  it("allows access when the hook returns true", async () => {
    const app = defineApi({} as any, {
      audit: { authorize: allow },
      webhooks: { authorize: allow },
    } as any);

    const audit = await app.request("/audit-logs");
    expect(audit.status).toBe(200);
    const hooks = await app.request("/webhooks");
    expect(hooks.status).toBe(200);
  });

  it("keeps routes reachable when no hook is configured (existing behaviour)", async () => {
    const app = defineApi({} as any, {
      audit: {},
    } as any);

    const audit = await app.request("/audit-logs");
    expect(audit.status).toBe(200);
  });
});
