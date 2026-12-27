/**
 * Drizzle-backed automation stores (optional — import from
 * `@honocube/automation/drizzle`).
 *
 * Bring your own tables: copy the per-dialect gists from the
 * feature-tables guide into your schema/migration (or declare them
 * with the shipped `./schema/*` factories), then pass `{ db, table }`.
 * Existing tables with different JS property names work via the
 * `columns` mapping; differing storage shapes via `transforms`.
 * Honocube never creates the tables.
 *
 * Values are shaped by the actual declared column: JSON fields
 * (`conditions`, `actions`, `actionDetails`) are native values in
 * `jsonb`/`json` columns and JSON text in text columns; booleans are
 * booleans except plain-integer columns; the run `timestamp` is epoch
 * milliseconds (`bigint` mode-number on PostgreSQL/MySQL — a 32-bit
 * integer would overflow). Reads tolerate legacy rows.
 */

import { eq, desc, and, or, isNull } from "drizzle-orm";
import type {
  AutomationRule,
  AutomationExecutionResult,
  PluginTenantScope,
  TableAdapterOptions,
} from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  assertTenantCreateAllowed,
  assertTenantImmutable,
  createColumnMapper,
  shapeJsonForColumn,
  parseJsonColumn,
  shapeBooleanForColumn,
  parseBooleanColumn,
  shapeEpochMsForColumn,
  parseEpochMsColumn,
} from "@honocube/contracts";
import type { AutomationRuleStore, AutomationRunStore } from "./store.js";

/** Canonical automation-rule fields the adapter maps onto your table. */
export type AutomationRuleField =
  | "id" | "name" | "description" | "enabled" | "resource" | "event"
  | "fromState" | "toState" | "conditions" | "matchAll" | "conditionGroups" | "conditionGroupsMatchAll" | "actions" | "tenantId";

export const AUTOMATION_RULE_FIELDS: readonly AutomationRuleField[] = [
  "id", "name", "description", "enabled", "resource", "event",
  "fromState", "toState", "conditions", "matchAll", "conditionGroups", "conditionGroupsMatchAll", "actions", "tenantId",
];

export type DrizzleAutomationRuleStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, AutomationRuleField>;

/** Canonical automation-run fields the adapter maps onto your table. */
export type AutomationRunField =
  | "id" | "ruleId" | "ruleName" | "triggerEvent" | "resource" | "recordId"
  | "status" | "timestamp" | "actionsExecuted" | "actionDetails" | "tenantId";

export const AUTOMATION_RUN_FIELDS: readonly AutomationRunField[] = [
  "id", "ruleId", "ruleName", "triggerEvent", "resource", "recordId",
  "status", "timestamp", "actionsExecuted", "actionDetails", "tenantId",
];

export type DrizzleAutomationRunStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, AutomationRunField>;

const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};

export function createDrizzleAutomationRuleStore<TDb = any, TTable = any>(
  options: DrizzleAutomationRuleStoreOptions<TDb, TTable>
): AutomationRuleStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<AutomationRuleField>({
    table,
    fields: AUTOMATION_RULE_FIELDS,
    // Legacy tables predating condition groups keep working (groups
    // simply absent); mapping them explicitly makes them required.
    optionalFields: ["conditionGroups", "conditionGroupsMatchAll"],
    columns: options.columns,
    transforms: options.transforms,
    owner: "automation rule store",
  });
  const col = (field: AutomationRuleField) => mapper.column(field) as any;
  const tenantCond = (scope: PluginTenantScope) =>
    tenantScopeCondition(scope, col("tenantId"), { eq, or, isNull });

  const toValues = (rule: AutomationRule) =>
    mapper.toDbValues({
      id: rule.id,
      name: rule.name,
      description: rule.description ?? null,
      enabled: shapeBooleanForColumn(col("enabled"), rule.enabled),
      resource: rule.resource,
      event: rule.event ?? null,
      fromState: rule.fromState ?? null,
      toState: rule.toState ?? null,
      conditions: shapeJsonForColumn(col("conditions"), rule.conditions ?? null),
      matchAll: shapeBooleanForColumn(col("matchAll"), rule.matchAll ?? null),
      conditionGroups: shapeJsonForColumn(col("conditionGroups"), rule.conditionGroups ?? null),
      conditionGroupsMatchAll: shapeBooleanForColumn(col("conditionGroupsMatchAll"), rule.conditionGroupsMatchAll ?? null),
      actions: shapeJsonForColumn(col("actions"), rule.actions),
      tenantId: rule.tenantId ?? null,
    });
  const fromRow = (row: any): AutomationRule => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      name: r.name as string,
      description: (r.description as string | null) ?? undefined,
      enabled: parseBooleanColumn(r.enabled) ?? false,
      resource: r.resource as string,
      event: ((r.event as string | null) ?? "*") as AutomationRule["event"],
      fromState: (r.fromState as string | null) ?? undefined,
      toState: (r.toState as string | null) ?? undefined,
      conditions: parseJsonColumn(r.conditions),
      matchAll: parseBooleanColumn(r.matchAll),
      conditionGroups: parseJsonColumn(r.conditionGroups),
      conditionGroupsMatchAll: parseBooleanColumn(r.conditionGroupsMatchAll),
      actions: parseJsonColumn(r.actions),
      tenantId: (r.tenantId as string | null) ?? undefined,
    };
  };
  const getRaw = async (id: string) => {
    const [row] = await db.select().from(table).where(eq(col("id"), id)).limit(1);
    return row ? fromRow(row) : undefined;
  };
  return {
    async add(rule, scope) {
      if (!rule.id) rule.id = `auto_${crypto.randomUUID()}`;
      const existing = await getRaw(rule.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), rule.tenantId, scope);
      if (existing) await db.update(table).set(toValues(rule)).where(eq(col("id"), rule.id));
      else await db.insert(table).values(toValues(rule));
      return rule;
    },
    async get(id, scope) {
      const [row] = await db
        .select()
        .from(table)
        .where(andAll([eq(col("id"), id), tenantCond(scope)]))
        .limit(1);
      const rule = row ? fromRow(row) : undefined;
      return rule && tenantScopeMatches(scope, rule.tenantId) ? rule : undefined;
    },
    async list(scope, resource) {
      // Resource predicate in SQL (perf B): dispatch enumerates per event,
      // so only wildcard + matching-resource rules cross the wire. The JS
      // filters below stay as the tenant/resource backstop.
      const conds: any[] = [tenantCond(scope)];
      if (resource && resource !== "*") {
        conds.push(or(eq(col("resource"), "*"), eq(col("resource"), resource)));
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
        .set(toValues(updated))
        .where(andAll([eq(col("id"), id), tenantCond(scope)]));
      return updated;
    },
    async delete(id, scope) {
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
      await db.delete(table).where(andAll([eq(col("id"), id), tenantCond(scope)]));
      return true;
    },
  };
}

export function createDrizzleAutomationRunStore<TDb = any, TTable = any>(
  options: DrizzleAutomationRunStoreOptions<TDb, TTable>
): AutomationRunStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<AutomationRunField>({
    table,
    fields: AUTOMATION_RUN_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "automation run store",
  });
  const col = (field: AutomationRunField) => mapper.column(field) as any;
  const tenantCond = (scope: PluginTenantScope) =>
    tenantScopeCondition(scope, col("tenantId"), { eq, or, isNull });

  const toValues = (run: AutomationExecutionResult) =>
    mapper.toDbValues({
      id: run.id,
      ruleId: run.ruleId,
      ruleName: run.ruleName,
      triggerEvent: run.triggerEvent,
      resource: run.resource,
      recordId: run.recordId == null ? null : String(run.recordId),
      status: run.status,
      timestamp: shapeEpochMsForColumn(col("timestamp"), run.timestamp),
      actionsExecuted: run.actionsExecuted,
      actionDetails: shapeJsonForColumn(col("actionDetails"), run.actionDetails ?? null),
      tenantId: run.tenantId ?? null,
    });
  const fromRow = (row: any): AutomationExecutionResult => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      ruleId: r.ruleId as string,
      ruleName: r.ruleName as string,
      triggerEvent: r.triggerEvent as string,
      resource: r.resource as string,
      recordId: (r.recordId as string | null) ?? undefined,
      status: r.status as AutomationExecutionResult["status"],
      timestamp: parseEpochMsColumn(r.timestamp) as number,
      actionsExecuted: Number(r.actionsExecuted),
      actionDetails: parseJsonColumn(r.actionDetails) ?? [],
      tenantId: (r.tenantId as string | null) ?? undefined,
    };
  };
  return {
    async record(result) {
      await db.insert(table).values(toValues(result));
    },
    async list(scope, limit) {
      let query = db.select().from(table).$dynamic();
      const cond = tenantCond(scope);
      if (cond) query = query.where(cond);
      query = query.orderBy(desc(col("timestamp")));
      if (limit && limit > 0) query = query.limit(limit);
      return (await query).map(fromRow).filter((r: AutomationExecutionResult) =>
        tenantScopeMatches(scope, r.tenantId)
      );
    },
    async clear(scope) {
      const cond = tenantCond(scope);
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
    },
  };
}
