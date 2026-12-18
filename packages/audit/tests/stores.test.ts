import { describe, it, expect } from "vitest";
import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { createMemoryAuditLogStore, type AuditLogStore } from "../src/store.js";
import { createDrizzleAuditLogStore } from "../src/drizzle.js";
import { declareAuditTable } from "../src/schema/sqlite.js";
import { createTestDb } from "./fixtures.js";
import type { AuditEntry } from "@honocube/contracts";

const entry = (overrides: Partial<AuditEntry> = {}): AuditEntry => ({
  resource: "posts",
  recordId: "1",
  action: "create",
  timestamp: new Date().toISOString(),
  ...overrides,
});

describe("AuditLogStore consumer modes (RFC 0002 §3.3)", () => {
  it("mode 1: memory store — record, filter, trail, clear", () => {
    const store = createMemoryAuditLogStore({ maxLogSize: 10 });
    store.record(entry({ id: "a1" }));
    store.record(entry({ id: "a2", action: "update", diff: [{ field: "price", from: 1, to: 2 }] }));
    store.record(entry({ id: "a3", resource: "users", recordId: "9" }));

    expect(store.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(3);
    expect(store.getEntries(SYSTEM_TENANT_SCOPE, { resource: "posts" })).toHaveLength(2);
    expect(store.getEntries(SYSTEM_TENANT_SCOPE, { action: "update" })).toHaveLength(1);
    expect(store.getEntry("a2", SYSTEM_TENANT_SCOPE)?.diff).toEqual([{ field: "price", from: 1, to: 2 }]);
    expect(store.getRecordTrail("users", "9", SYSTEM_TENANT_SCOPE)).toHaveLength(1);

    store.clear(SYSTEM_TENANT_SCOPE);
    expect(store.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(0);
  });

  it("mode 2: drizzle store over the declared schema", async () => {
    const { db, client } = await createTestDb();
    const table = declareAuditTable();
    await client.execute(`CREATE TABLE audit_logs (
      id TEXT PRIMARY KEY, resource TEXT NOT NULL, record_id TEXT NOT NULL,
      action TEXT NOT NULL, actor_id TEXT, impersonator_id TEXT, source TEXT, tenant_id TEXT,
      diff TEXT, old_data TEXT, new_data TEXT, metadata TEXT, ip TEXT,
      user_agent TEXT, timestamp TEXT NOT NULL
    )`);

    const store = createDrizzleAuditLogStore({ db, table });

    await store.record(
      entry({
        id: "d1",
        actorId: "u9",
        diff: [{ field: "title", from: "a", to: "b" }],
        oldData: { title: "a" },
        newData: { title: "b" },
      })
    );
    await store.record(entry({ id: "d2", action: "delete" }));

    const all = await store.getEntries(SYSTEM_TENANT_SCOPE);
    expect(all).toHaveLength(2);
    const first = await store.getEntry("d1", SYSTEM_TENANT_SCOPE);
    expect(first?.actorId).toBe("u9");
    expect(first?.diff).toEqual([{ field: "title", from: "a", to: "b" }]);
    expect(first?.newData).toEqual({ title: "b" });
    expect(await store.getRecordTrail("posts", "1", SYSTEM_TENANT_SCOPE)).toHaveLength(2);
    await store.clear(SYSTEM_TENANT_SCOPE);
    expect(await store.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(0);
  });

  it("mode 3: bring-your-own table (same property shape as declareAuditTable)", async () => {
    const { db, client } = await createTestDb();
    await client.execute(`CREATE TABLE legacy_audit (
      id TEXT PRIMARY KEY, resource TEXT NOT NULL, record_id TEXT NOT NULL,
      action TEXT NOT NULL, actor_id TEXT, impersonator_id TEXT, source TEXT, tenant_id TEXT,
      diff TEXT, old_data TEXT, new_data TEXT, metadata TEXT, ip TEXT,
      user_agent TEXT, timestamp TEXT NOT NULL
    )`);

    // A consumer-owned table with the documented property names — no
    // declareAuditTable involved.
    const legacyTable = sqliteTable("legacy_audit", {
      id: text("id").primaryKey(),
      resource: text("resource").notNull(),
      recordId: text("record_id").notNull(),
      action: text("action").notNull(),
      actorId: text("actor_id"),
      impersonatorId: text("impersonator_id"),
      tenantId: text("tenant_id"),
      diff: text("diff"),
      oldData: text("old_data"),
      newData: text("new_data"),
      metadata: text("metadata"),
      ip: text("ip"),
      userAgent: text("user_agent"),
      timestamp: text("timestamp").notNull(),
    });

    const store = createDrizzleAuditLogStore({ db, table: legacyTable });
    await store.record(entry({ id: "l1" }));
    expect(await store.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
  });

  it("mode 4: custom port implementation", async () => {
    const seen: AuditEntry[] = [];
    const custom: AuditLogStore = {
      record: (input) => {
        const full = {
          ...input,
          id: input.id ?? `c${seen.length + 1}`,
          timestamp: input.timestamp ?? new Date().toISOString(),
        } as AuditEntry;
        seen.push(full);
        return full;
      },
      getEntries: () => seen,
      getEntry: (id) => seen.find((e) => String(e.id) === String(id)),
      getRecordTrail: (resource, recordId) =>
        seen.filter((e) => e.resource === resource && String(e.recordId) === String(recordId)),
      clear: () => {
        seen.length = 0;
      },
    };

    custom.record(entry({ id: "x1" }));
    expect(custom.getEntries(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
    expect((await custom.getEntry("x1", SYSTEM_TENANT_SCOPE))?.id).toBe("x1");
  });
});
