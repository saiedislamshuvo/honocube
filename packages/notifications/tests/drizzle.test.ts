import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
import { describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createNotificationEngine } from "../src/plugin.js";
import { createDrizzleNotificationStore, createDrizzleNotificationRuleStore } from "../src/drizzle.js";
import { declareNotificationTable, declareNotificationRuleTable } from "../src/schema/sqlite.js";
import type { NotificationRule } from "@honocube/contracts";

const rule: NotificationRule = {
  id: "persistent-rule",
  name: "Durable rule",
  enabled: true,
  resource: "tickets",
  event: "create",
  conditions: [{ field: "priority", operator: "equals", value: "urgent" }],
  template: { title: "Ticket {{id}}", body: "Urgent" },
  channels: [{ type: "in_app" }],
};

describe("Durable notifications (issue #351)", () => {
  it("restores stored rules and notifications between engine instances", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(`CREATE TABLE notifications (id TEXT PRIMARY KEY, rule_id TEXT, title TEXT NOT NULL, body TEXT NOT NULL, severity TEXT NOT NULL DEFAULT 'info', resource TEXT, record_id TEXT, data TEXT, read INTEGER NOT NULL DEFAULT false, created_at INTEGER NOT NULL, tenant_id TEXT)`);
    await client.execute(`CREATE TABLE notification_rules (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, enabled INTEGER NOT NULL DEFAULT true, resource TEXT NOT NULL, event TEXT, conditions TEXT, match_all INTEGER, template TEXT NOT NULL, channels TEXT NOT NULL, tenant_id TEXT)`);
    const store = createDrizzleNotificationStore({ db, table: declareNotificationTable() });
    const rules = createDrizzleNotificationRuleStore({ db, table: declareNotificationRuleTable() });
    const engine = createNotificationEngine({ store, ruleStore: rules, initialRules: [rule] });
    const results = await engine.processEvent({ resource: "tickets", type: "create", data: { id: 7, priority: "urgent" } } as any);
    expect(results).toHaveLength(1);
    expect(await store.list(SYSTEM_TENANT_SCOPE)).toHaveLength(1);
    expect(await engine.getRules()).toHaveLength(1);
    const restored = createNotificationEngine({ store, ruleStore: rules });
    expect(await restored.getRules()).toHaveLength(1);
    expect(await restored.store.markAllAsRead(SYSTEM_TENANT_SCOPE)).toBe(1);
    expect(await restored.store.list(SYSTEM_TENANT_SCOPE, { read: true })).toHaveLength(1);
    expect((await restored.updateRule(rule.id, { enabled: false }))?.enabled).toBe(false);
    expect(await restored.removeRule(rule.id)).toBe(true);
  });
});
