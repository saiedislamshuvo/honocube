/**
 * AutomationRuleStore / AutomationRunStore — the persistence ports for
 * workflow rules and their execution logs. (RFC 0002 §3.1 — no schema is
 * imposed; `./schema/*` defines the canonical row shapes.)
 */

import type { AutomationRule, AutomationExecutionResult, PluginTenantScope } from "@honocube/contracts";
import { tagMemoryStore } from "@honocube/contracts";
import {
  tenantScopeMatches,
  assertTenantCreateAllowed,
  assertTenantImmutable,
} from "@honocube/contracts";

export interface AutomationRuleStore {
  // Every operation takes an explicit tenant scope (C4): another
  // tenant's rule reads as absent, updates cannot re-stamp tenant
  // (rule theft), and cross-tenant id reuse throws 409. Dispatch
  // enumeration passes SYSTEM_TENANT_SCOPE explicitly.
  add(rule: AutomationRule, scope?: PluginTenantScope): AutomationRule | Promise<AutomationRule>;
  get(id: string, scope: PluginTenantScope): (AutomationRule | undefined) | Promise<AutomationRule | undefined>;
  list(scope: PluginTenantScope, resource?: string): AutomationRule[] | Promise<AutomationRule[]>;
  update(id: string, updates: Partial<AutomationRule>, scope: PluginTenantScope): (AutomationRule | undefined) | Promise<AutomationRule | undefined>;
  delete(id: string, scope: PluginTenantScope): boolean | Promise<boolean>;
}

export interface AutomationRunStore {
  record(result: AutomationExecutionResult): void | Promise<void>;
  list(scope: PluginTenantScope, limit?: number): AutomationExecutionResult[] | Promise<AutomationExecutionResult[]>;
  clear(scope: PluginTenantScope): void | Promise<void>;
}

export function createMemoryAutomationRuleStore(
  initialRules: AutomationRule[] = []
): AutomationRuleStore {
  const rules = new Map<string, AutomationRule>();
  for (const rule of initialRules) rules.set(rule.id, { ...rule });

  return tagMemoryStore({
    add(rule, scope) {
      const existing = rules.get(rule.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), rule.tenantId, scope);
      rules.set(rule.id, rule);
      return rule;
    },
    get(id, scope) {
      const rule = rules.get(id);
      return rule && tenantScopeMatches(scope, rule.tenantId) ? rule : undefined;
    },
    list(scope, resource) {
      const all = Array.from(rules.values()).filter((r) =>
        tenantScopeMatches(scope, r.tenantId)
      );
      return resource ? all.filter((r) => r.resource === resource || r.resource === "*") : all;
    },
    update(id, updates, scope) {
      const existing = rules.get(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
      assertTenantImmutable(existing.tenantId, updates.tenantId);
      const updated = { ...existing, ...updates, id, tenantId: existing.tenantId };
      rules.set(id, updated);
      return updated;
    },
    delete(id, scope) {
      const existing = rules.get(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
      return rules.delete(id);
    },
  }, "automation.rule-store");
}

export function createMemoryAutomationRunStore(maxLogs = 500): AutomationRunStore & { runs: AutomationExecutionResult[] } {
  const runs: AutomationExecutionResult[] = [];
  return tagMemoryStore({
    runs,
    record(result) {
      runs.unshift(result);
      if (runs.length > maxLogs) runs.length = maxLogs;
    },
    list(scope, limit) {
      const scoped = runs.filter((r) => tenantScopeMatches(scope, r.tenantId));
      return limit && limit > 0 ? scoped.slice(0, limit) : scoped;
    },
    clear(scope) {
      for (let i = runs.length - 1; i >= 0; i--) {
        if (tenantScopeMatches(scope, runs[i]!.tenantId)) runs.splice(i, 1);
      }
    },
  }, "automation.run-store");
}
