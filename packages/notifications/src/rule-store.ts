import type { NotificationRule } from "@honocube/contracts";

export interface NotificationRuleStore {
  add(rule: NotificationRule): NotificationRule | Promise<NotificationRule>;
  get(id: string): (NotificationRule | undefined) | Promise<NotificationRule | undefined>;
  list(resource?: string): NotificationRule[] | Promise<NotificationRule[]>;
  update(id: string, updates: Partial<NotificationRule>): (NotificationRule | undefined) | Promise<NotificationRule | undefined>;
  delete(id: string): boolean | Promise<boolean>;
}

export function createMemoryNotificationRuleStore(initialRules: NotificationRule[] = []): NotificationRuleStore {
  const rules = new Map(initialRules.map((rule) => [rule.id, rule]));
  return {
    add(rule) { rules.set(rule.id, rule); return rule; },
    get(id) { return rules.get(id); },
    list(resource) {
      const all = [...rules.values()];
      return resource && resource !== "*" ? all.filter((r) => r.resource === "*" || r.resource === resource) : all;
    },
    update(id, updates) {
      const existing = rules.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...updates, id };
      rules.set(id, updated);
      return updated;
    },
    delete(id) { return rules.delete(id); },
  };
}
