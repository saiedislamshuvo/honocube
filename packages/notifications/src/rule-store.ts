import type { NotificationRule, PluginTenantScope } from "@honocube/contracts";
import { tagMemoryStore } from "@honocube/contracts";
import {
  tenantScopeMatches,
  assertTenantCreateAllowed,
  assertTenantImmutable,
} from "@honocube/contracts";

export interface NotificationRuleStore {
  // Every operation takes an explicit tenant scope (C4): another
  // tenant's rule reads as absent, updates cannot re-stamp tenant,
  // cross-tenant id reuse throws 409. Dispatch passes SYSTEM scope.
  add(rule: NotificationRule, scope?: PluginTenantScope): NotificationRule | Promise<NotificationRule>;
  get(id: string, scope: PluginTenantScope): (NotificationRule | undefined) | Promise<NotificationRule | undefined>;
  list(scope: PluginTenantScope, resource?: string): NotificationRule[] | Promise<NotificationRule[]>;
  update(id: string, updates: Partial<NotificationRule>, scope: PluginTenantScope): (NotificationRule | undefined) | Promise<NotificationRule | undefined>;
  delete(id: string, scope: PluginTenantScope): boolean | Promise<boolean>;
}

export function createMemoryNotificationRuleStore(initialRules: NotificationRule[] = []): NotificationRuleStore {
  const rules = new Map(initialRules.map((rule) => [rule.id, rule]));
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
      const all = [...rules.values()].filter((r) => tenantScopeMatches(scope, r.tenantId));
      return resource && resource !== "*" ? all.filter((r) => r.resource === "*" || r.resource === resource) : all;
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
  }, "notifications.rule-store");
}
