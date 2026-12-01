/**
 * AutomationRuleStore / AutomationRunStore — the persistence ports for
 * workflow rules and their execution logs. (RFC 0002 §3.1 — no schema is
 * imposed; `./schema/*` defines the canonical row shapes.)
 */

import type { AutomationRule, AutomationExecutionResult } from "@honocube/contracts";

export interface AutomationRuleStore {
  add(rule: AutomationRule): AutomationRule | Promise<AutomationRule>;
  get(id: string): (AutomationRule | undefined) | Promise<AutomationRule | undefined>;
  list(resource?: string): AutomationRule[] | Promise<AutomationRule[]>;
  update(id: string, updates: Partial<AutomationRule>): (AutomationRule | undefined) | Promise<AutomationRule | undefined>;
  delete(id: string): boolean | Promise<boolean>;
}

export interface AutomationRunStore {
  record(result: AutomationExecutionResult): void | Promise<void>;
  list(limit?: number): AutomationExecutionResult[] | Promise<AutomationExecutionResult[]>;
  clear(): void | Promise<void>;
}

export function createMemoryAutomationRuleStore(
  initialRules: AutomationRule[] = []
): AutomationRuleStore {
  const rules = new Map<string, AutomationRule>();
  for (const rule of initialRules) rules.set(rule.id, { ...rule });

  return {
    add(rule) {
      rules.set(rule.id, rule);
      return rule;
    },
    get(id) {
      return rules.get(id);
    },
    list(resource) {
      const all = Array.from(rules.values());
      return resource ? all.filter((r) => r.resource === resource || r.resource === "*") : all;
    },
    update(id, updates) {
      const existing = rules.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...updates, id };
      rules.set(id, updated);
      return updated;
    },
    delete(id) {
      return rules.delete(id);
    },
  };
}

export function createMemoryAutomationRunStore(maxLogs = 500): AutomationRunStore & { runs: AutomationExecutionResult[] } {
  const runs: AutomationExecutionResult[] = [];
  return {
    runs,
    record(result) {
      runs.unshift(result);
      if (runs.length > maxLogs) runs.length = maxLogs;
    },
    list(limit) {
      return limit && limit > 0 ? runs.slice(0, limit) : runs;
    },
    clear() {
      runs.length = 0;
    },
  };
}
