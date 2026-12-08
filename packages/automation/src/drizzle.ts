import { eq, desc } from "drizzle-orm";
import type { AutomationRule, AutomationExecutionResult } from "@honocube/contracts";
import type { AutomationRuleStore, AutomationRunStore } from "./store.js";

function parseJson<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}

export function createDrizzleAutomationRuleStore(options: { db: any; table: any }): AutomationRuleStore {
  const { db, table } = options;
  const toRow = (rule: AutomationRule) => ({
    id: rule.id,
    name: rule.name,
    description: rule.description ?? null,
    enabled: rule.enabled,
    resource: rule.resource,
    event: rule.event ?? null,
    fromState: rule.fromState ?? null,
    toState: rule.toState ?? null,
    conditions: rule.conditions ? JSON.stringify(rule.conditions) : null,
    matchAll: rule.matchAll ?? null,
    actions: JSON.stringify(rule.actions),
    tenantId: rule.tenantId ?? null,
  });
  const fromRow = (row: any): AutomationRule => ({
    id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    enabled: Boolean(row.enabled),
    resource: row.resource,
    event: row.event ?? "*",
    fromState: row.fromState ?? undefined,
    toState: row.toState ?? undefined,
    conditions: row.conditions ? parseJson(row.conditions) : undefined,
    matchAll: row.matchAll ?? undefined,
    actions: parseJson(row.actions),
    tenantId: row.tenantId ?? undefined,
  });

  return {
    async add(rule) {
      if (!rule.id) rule.id = `auto_${crypto.randomUUID()}`;
      await db.insert(table).values(toRow(rule));
      return rule;
    },
    async get(id) {
      const [row] = await db.select().from(table).where(eq(table.id, id)).limit(1);
      return row ? fromRow(row) : undefined;
    },
    async list(resource) {
      const rows = await db.select().from(table);
      let items = rows.map(fromRow);
      if (resource && resource !== "*") {
        items = items.filter((r: AutomationRule) => r.resource === "*" || r.resource === resource);
      }
      return items;
    },
    async update(id, updates) {
      const [row] = await db.select().from(table).where(eq(table.id, id)).limit(1);
      if (!row) return undefined;
      const updated = { ...fromRow(row), ...updates, id };
      await db.update(table).set(toRow(updated)).where(eq(table.id, id));
      return updated;
    },
    async delete(id) {
      const [row] = await db.select({ id: table.id }).from(table).where(eq(table.id, id)).limit(1);
      if (!row) return false;
      await db.delete(table).where(eq(table.id, id));
      return true;
    },
  };
}

export function createDrizzleAutomationRunStore(options: { db: any; table: any }): AutomationRunStore {
  const { db, table } = options;
  const toRow = (run: AutomationExecutionResult) => ({
    id: run.id,
    ruleId: run.ruleId,
    ruleName: run.ruleName,
    triggerEvent: run.triggerEvent,
    resource: run.resource,
    recordId: run.recordId == null ? null : String(run.recordId),
    status: run.status,
    timestamp: run.timestamp,
    actionsExecuted: run.actionsExecuted,
    actionDetails: JSON.stringify(run.actionDetails),
    tenantId: run.tenantId ?? null,
  });
  const fromRow = (row: any): AutomationExecutionResult => ({
    id: row.id,
    ruleId: row.ruleId,
    ruleName: row.ruleName,
    triggerEvent: row.triggerEvent,
    resource: row.resource,
    recordId: row.recordId ?? undefined,
    status: row.status,
    timestamp: Number(row.timestamp),
    actionsExecuted: Number(row.actionsExecuted),
    actionDetails: row.actionDetails ? parseJson(row.actionDetails) : [],
    tenantId: row.tenantId ?? undefined,
  });
  return {
    async record(result) {
      await db.insert(table).values(toRow(result));
    },
    async list(limit) {
      let query = db.select().from(table).orderBy(desc(table.timestamp)).$dynamic();
      if (limit && limit > 0) query = query.limit(limit);
      return (await query).map(fromRow);
    },
    async clear() {
      await db.delete(table);
    },
  };
}
