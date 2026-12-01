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

  // NOTE: /audit-logs routes now come from the @honocube/audit feature and are
  // guarded by its own `authorize` option — covered in packages/audit/tests
  // (RFC 0003 Phase 3.1).

  // NOTE: /notifications and /notification-rules routes now come from the
  // @honocube/notifications feature and are guarded by its own `authorize`
  // option — covered in packages/notifications/tests (RFC 0003 Phase 3.4).

  // NOTE: /custom-fields routes now come from the @honocube/custom-fields
  // feature and are guarded by its own `authorize` option — covered in
  // packages/custom-fields/tests (RFC 0003 Phase 3.3).

  // NOTE: /automations routes now come from the @honocube/automation feature
  // and are guarded by its own `authorize` option — covered in
  // packages/automation/tests (RFC 0003 Phase 3.5).

  // NOTE: /webhooks routes now come from the @honocube/webhooks feature and
  // are guarded by its own `authorize` option — covered in
  // packages/webhooks/tests (RFC 0003 Phase 3.2).

  // NOTE: /domains routes now come from the @honocube/domains feature —
  // covered in packages/domains/tests (RFC 0003 Phase 3.9).

  it("guards the factory impersonation route with its authorize hook", async () => {
    const app = defineApi({} as any, {
      impersonation: { authorize: deny },
    } as any);

    const res = await app.request("/impersonate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetUserId: "u1" }),
    });
    expect(res.status).toBe(403);
  });

  it("allows access when the hook returns true", async () => {
    const app = defineApi({} as any, {
      impersonation: { authorize: allow },
    } as any);

    const res = await app.request("/impersonate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ targetUserId: "u1", originalUser: { id: "admin", name: "Admin" } }),
    });
    expect(res.status).not.toBe(403);
  });
});
