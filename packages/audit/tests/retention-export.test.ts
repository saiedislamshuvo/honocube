import { describe, it, expect, vi } from "vitest";
import { SYSTEM_TENANT_SCOPE, tenantScope } from "@honocube/contracts";
import { createMemoryAuditLogStore } from "../src/store.js";
import {
  applyAuditRetention,
  auditEntriesToCsv,
  createAuditRetentionJob,
} from "../src/retention.js";
import { createAuditPlugin } from "../src/plugin.js";
import { createApp } from "@honocube/api";

const old = "2026-01-01T00:00:00.000Z";
const recent = new Date().toISOString();

async function seeded() {
  const store = createMemoryAuditLogStore();
  await store.record({ resource: "orders", recordId: 1, action: "create", tenantId: "t1", timestamp: old, diff: [{ field: "total", from: 1, to: 2 }] });
  await store.record({ resource: "orders", recordId: 2, action: "update", tenantId: "t1", timestamp: recent });
  await store.record({ resource: "orders", recordId: 3, action: "create", tenantId: "t2", timestamp: old });
  return store;
}

describe("audit retention + export", () => {
  it("retention archives then deletes only the scoped tenant's old entries", async () => {
    const store = await seeded();
    const archive = vi.fn(async (_entries: any[]) => {});
    const result = await applyAuditRetention({
      store,
      scope: tenantScope("t1"),
      olderThanDays: 90,
      archive,
    });
    expect(result.deleted).toBe(1);
    expect(result.archived).toBe(1);
    expect(archive.mock.calls[0]![0][0].recordId).toBe(1);
    expect(await store.getEntries(tenantScope("t1"))).toHaveLength(1);
    expect(await store.getEntries(tenantScope("t2"))).toHaveLength(1); // untouched
  });

  it("archive failure aborts deletion; system scope retains all tenants", async () => {
    const store = await seeded();
    await expect(
      applyAuditRetention({
        store,
        scope: SYSTEM_TENANT_SCOPE,
        olderThanDays: 90,
        archive: async () => { throw new Error("storage down"); },
      })
    ).rejects.toThrow("storage down");
    expect(await store.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(3);
    const result = await applyAuditRetention({
      store, scope: SYSTEM_TENANT_SCOPE, olderThanDays: 90,
    });
    expect(result.deleted).toBe(2);
  });

  it("retention job handler runs tenant-scoped", async () => {
    const store = await seeded();
    const job = createAuditRetentionJob({ store, olderThanDays: 90 });
    expect(job.name).toBe("audit.retention");
    await job.handler!({ tenantId: "t2" }, {} as any);
    expect(await store.getEntries(tenantScope("t2"))).toHaveLength(0);
    expect(await store.getEntries(tenantScope("t1"))).toHaveLength(2);
  });

  it("CSV export preserves diff, escapes cells", async () => {
    const store = await seeded();
    const entries = await store.getEntries(tenantScope("t1"));
    const csv = auditEntriesToCsv(entries);
    expect(csv.split("\n")[0]).toContain("diff");
    expect(csv).toContain('"[{""field"":""total""');
  });

  it("GET /audit-logs/export csv+json, tenant scoped", async () => {
    const store = await seeded();
    const app = createApp({
      adapter: {} as any,
      getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
      plugins: [createAuditPlugin({ public: true, store })],
    } as any);
    const api = app.defineApi({});
    const asT1 = { headers: { "x-tenant": "t1" } };
    const json = await api.request("/audit-logs/export?format=json", asT1);
    expect(json.status).toBe(200);
    expect((await json.json()).total).toBe(2);
    const csv = await api.request("/audit-logs/export?format=csv", asT1);
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(await csv.text()).toContain("orders");
    const bad = await api.request("/audit-logs/export?format=xml", asT1);
    expect(bad.status).toBe(400);
  });
});
