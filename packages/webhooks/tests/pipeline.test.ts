import { describe, it, expect, vi } from "vitest";
import {
  signWebhookPayload,
  verifyWebhookSignature,
  isWebhookEventMatch,
  generateWebhookSecret,
} from "@honocube/contracts";
import {
  calculateRetryBackoff,
  dispatchSingleWebhook,
  processOutboxQueue,
  toWebhookEndpointConfig,
  seedWebhookEndpoints,
} from "../src/pipeline.js";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { createTestDb } from "./fixtures.js";
import type { OutboxRecord } from "@honocube/contracts";

const sampleRecord = (): OutboxRecord => ({
  id: "ob1",
  resource: "orders",
  recordId: 7,
  event: "create",
  payload: { id: 7, total: 10 },
  status: "pending",
  attempts: 0,
  createdAt: new Date().toISOString(),
});

describe("webhook pipeline primitives", () => {
  it("signs and verifies payloads (HMAC-SHA256)", async () => {
    const sig = await signWebhookPayload({ hello: "world" }, "whsec_test");
    expect(sig).toMatch(/^t=\d+,v1=[0-9a-f]+$/);
    const ok = await verifyWebhookSignature({ hello: "world" }, sig, "whsec_test");
    expect(ok.valid).toBe(true);
    const bad = await verifyWebhookSignature({ hello: "tampered" }, sig, "whsec_test");
    expect(bad.valid).toBe(false);
  });

  it("matches event subscriptions and computes backoff", () => {
    expect(isWebhookEventMatch(["*"], "orders", "create")).toBe(true);
    expect(isWebhookEventMatch(["orders.*"], "orders", "create")).toBe(true);
    expect(isWebhookEventMatch(["orders.create"], "orders", "create")).toBe(true);
    expect(isWebhookEventMatch(["payments.create"], "orders", "create")).toBe(false);
    expect(calculateRetryBackoff(1)).toBeGreaterThanOrEqual(1000);
    expect(calculateRetryBackoff(3)).toBeGreaterThan(calculateRetryBackoff(1));
  });

  it("dispatchSingleWebhook posts signed payloads and reports failures honestly", async () => {
    const okFetch = vi.fn(async () => new Response("ok", { status: 200 }));
    const ok = await dispatchSingleWebhook(
      { url: "https://x.test/hook", secret: "s", disabled: false },
      sampleRecord(),
      { fetchFn: okFetch as any }
    );
    expect(ok.statusCode).toBe(200);
    expect(ok.error).toBeFalsy();
    const headers = new Headers((okFetch.mock.calls[0] as any[])[1].headers);
    expect(headers.get("X-Honocube-Signature")).toMatch(/^t=\d+,v1=/);

    const failFetch = vi.fn(async () => new Response("nope", { status: 500 }));
    const fail = await dispatchSingleWebhook(
      { url: "https://x.test/hook", secret: "s", disabled: false },
      sampleRecord(),
      { fetchFn: failFetch as any }
    );
    expect(fail.statusCode).toBe(500);

    const throwFetch = vi.fn(async () => {
      throw new Error("DNS resolution failed");
    });
    const err = await dispatchSingleWebhook(
      { url: "https://x.test/hook", secret: "s", disabled: false },
      sampleRecord(),
      { fetchFn: throwFetch as any }
    );
    expect(err.error).toContain("DNS resolution failed");
    expect(err.statusCode).toBeNull();
  });

  it("converts between registry and dispatch endpoint views", () => {
    const seeded = seedWebhookEndpoints([
      { url: "https://x.test/a", secret: "s1", events: ["orders.*"], disabled: false },
      { url: "https://x.test/b", secret: "s2" },
    ]);
    expect(seeded).toHaveLength(2);
    expect(seeded[0].id).toBe("wh_1");
    expect(seeded[0].enabled).toBe(true);
    expect(seeded[1].events).toEqual(["*"]);
    const cfg = toWebhookEndpointConfig(seeded[0]);
    expect(cfg.disabled).toBe(false);
    expect(cfg.events).toEqual(["orders.*"]);
  });

  it("generates secrets", () => {
    expect(generateWebhookSecret()).toMatch(/^whsec_[0-9a-f]+$/);
  });
});

describe("processOutboxQueue selection (P1 single delivery path)", () => {
  const outboxTable = sqliteTable("webhook_outboxes", {
    id: text("id").primaryKey(),
    resource: text("resource").notNull(),
    recordId: text("record_id").notNull(),
    event: text("event").notNull(),
    payload: text("payload"),
    headers: text("headers"),
    tenantId: text("tenant_id"),
    status: text("status").notNull(),
    attempts: integer("attempts").notNull(),
    lastError: text("last_error"),
    nextRetryAt: text("next_retry_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at"),
  });

  it("never picks processing (jobs-owned) or terminal failed rows", async () => {
    const { adapter, client } = await createTestDb();
    const now = new Date().toISOString();
    const past = new Date(Date.now() - 60_000).toISOString();
    const rows: [string, string, number, string | null][] = [
      ["pending-row", "pending", 0, null],
      ["processing-row", "processing", 1, past], // jobs-owned: queue retry owns it
      ["terminal-failed", "failed", 1, null], // non-retryable dead letter
      ["due-failed", "failed", 1, past], // explicitly scheduled retry
    ];
    for (const [id, status, attempts, nextRetryAt] of rows) {
      await client.execute({
        sql: `INSERT INTO webhook_outboxes
          (id, resource, record_id, event, payload, tenant_id, status, attempts, next_retry_at, created_at)
          VALUES (?, 'orders', '7', 'create', '{}', 'acme', ?, ?, ?, ?)`,
        args: [id, status, attempts, nextRetryAt, now],
      });
    }
    const fetchFn = vi.fn(async () => new Response("ok"));
    const result = await processOutboxQueue(adapter, {
      outboxTable,
      endpoints: [{
        url: "https://hooks.test/a", secret: "whsec_test",
        events: ["orders.*"], tenantId: "acme",
      }],
      fetch: fetchFn as any,
    });
    expect(result.processed).toBe(2);
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const statuses = await client.execute(
      "SELECT id, status FROM webhook_outboxes ORDER BY id"
    );
    expect(Object.fromEntries(statuses.rows.map((r: any) => [r.id, r.status]))).toEqual({
      "due-failed": "delivered",
      "pending-row": "delivered",
      "processing-row": "processing",
      "terminal-failed": "failed",
    });
  });
});
