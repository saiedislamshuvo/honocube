import { eq, desc, and, or, isNull } from "drizzle-orm";
import type { AutomationRule, AutomationExecutionResult, PluginTenantScope } from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  assertTenantCreateAllowed,
  assertTenantImmutable,
} from "@honocube/contracts";

const tenantCond = (scope: PluginTenantScope, column: any) =>
  column ? tenantScopeCondition(scope, column, { eq, or, isNull }) : undefined;
const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};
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

  const getRaw = async (id: string) => {
    const [row] = await db.select().from(table).where(eq(table.id, id)).limit(1);
    return row ? fromRow(row) : undefined;
  };
  return {
    async add(rule, scope) {
      if (!rule.id) rule.id = `auto_${crypto.randomUUID()}`;
      const existing = await getRaw(rule.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), rule.tenantId, scope);
      if (existing) await db.update(table).set(toRow(rule)).where(eq(table.id, rule.id));
      else await db.insert(table).values(toRow(rule));
      return rule;
    },
    async get(id, scope) {
      const [row] = await db
        .select()
        .from(table)
        .where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]))
        .limit(1);
      const rule = row ? fromRow(row) : undefined;
      return rule && tenantScopeMatches(scope, rule.tenantId) ? rule : undefined;
    },
    async list(scope, resource) {
      // Resource predicate in SQL (perf B): dispatch enumerates per event,
      // so only wildcard + matching-resource rules cross the wire. The JS
      // filters below stay as the tenant/resource backstop.
      const conds: any[] = [tenantCond(scope, table.tenantId)];
      if (resource && resource !== "*") {
        conds.push(or(eq(table.resource, "*"), eq(table.resource, resource)));
      }
      let query = db.select().from(table).$dynamic();
      const cond = andAll(conds);
      if (cond) query = query.where(cond);
      const rows = await query;
      let items = rows.map(fromRow).filter((r: AutomationRule) =>
        tenantScopeMatches(scope, r.tenantId)
      );
      if (resource && resource !== "*") {
        items = items.filter((r: AutomationRule) => r.resource === "*" || r.resource === resource);
      }
      return items;
    },
    async update(id, updates, scope) {
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
      assertTenantImmutable(existing.tenantId, updates.tenantId);
      const updated = { ...existing, ...updates, id, tenantId: existing.tenantId };
      await db
        .update(table)
        .set(toRow(updated))
        .where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]));
      return updated;
    },
    async delete(id, scope) {
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
      await db.delete(table).where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]));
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
    async list(scope, limit) {
      let query = db.select().from(table).$dynamic();
      const cond = tenantCond(scope, table.tenantId);
      if (cond) query = query.where(cond);
      query = query.orderBy(desc(table.timestamp));
      if (limit && limit > 0) query = query.limit(limit);
      return (await query).map(fromRow).filter((r: AutomationExecutionResult) =>
        tenantScopeMatches(scope, r.tenantId)
      );
    },
    async clear(scope) {
      const cond = tenantCond(scope, table.tenantId);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
    },
  };
}
