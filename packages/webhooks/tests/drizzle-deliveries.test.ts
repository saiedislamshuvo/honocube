import { describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { tenantScope } from "@honocube/contracts";
import { createDrizzleDeliveryStore } from "../src/drizzle.js";
import { declareWebhookDeliveryTable } from "../src/schema/sqlite.js";

// Perf B: the delivery status predicate runs in SQL before LIMIT.
// Filtering after LIMIT returned short/empty pages whenever the newest
// rows were mostly the other status.
describe("Drizzle delivery store status pushdown (perf B)", () => {
  it("returns a full success page even when the newest rows all failed", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(`CREATE TABLE webhook_deliveries (
      id TEXT PRIMARY KEY, outbox_id TEXT, endpoint_url TEXT NOT NULL,
      event TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, status_code INTEGER,
      duration_ms INTEGER NOT NULL DEFAULT 0, error TEXT, request_headers TEXT,
      request_payload TEXT, response_body TEXT, tenant_id TEXT, timestamp TEXT NOT NULL
    )`);
    const store = createDrizzleDeliveryStore({ db, table: declareWebhookDeliveryTable() });
    // Oldest 10 succeed, newest 30 fail (500 + error), plus edge rows:
    // 2xx-with-error and NULL status_code both count as failure.
    for (let i = 0; i < 40; i++) {
      const success = i < 10;
      await store.record({
        id: `d${i}`,
        tenantId: "tenant-a",
        endpointUrl: "https://example.test/hook",
        event: "create",
        attempt: 1,
        statusCode: success ? 200 : 500,
        durationMs: 1,
        error: success ? null : "boom",
        timestamp: new Date(1700000000000 + i * 1000).toISOString(),
      } as any);
    }
    await store.record({
      id: "edge-error-2xx", tenantId: "tenant-a", endpointUrl: "https://example.test/hook",
      event: "create", attempt: 1, statusCode: 200, durationMs: 1, error: "timeout after headers",
      timestamp: new Date(1700000000000 + 41 * 1000).toISOString(),
    } as any);
    await store.record({
      id: "edge-null-status", tenantId: "tenant-a", endpointUrl: "https://example.test/hook",
      event: "create", attempt: 1, statusCode: null, durationMs: 1, error: null,
      timestamp: new Date(1700000000000 + 42 * 1000).toISOString(),
    } as any);
    await store.record({
      id: "other-tenant-success", tenantId: "tenant-b", endpointUrl: "https://example.test/hook",
      event: "create", attempt: 1, statusCode: 204, durationMs: 1, error: null,
      timestamp: new Date(1700000000000 + 43 * 1000).toISOString(),
    } as any);

    const successes = await store.list({ tenant: tenantScope("tenant-a"), status: "success", limit: 5 });
    expect(successes).toHaveLength(5);
    expect(successes.every((d) => d.statusCode === 200 && !d.error)).toBe(true);
    // Newest successes first (d9..d5), not an empty page.
    expect(successes.map((d) => d.id)).toEqual(["d9", "d8", "d7", "d6", "d5"]);

    const failures = await store.list({ tenant: tenantScope("tenant-a"), status: "failure", limit: 3 });
    expect(failures.map((d) => d.id)).toEqual(["edge-null-status", "edge-error-2xx", "d39"]);
  });
});
