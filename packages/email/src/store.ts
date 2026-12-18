/**
 * EmailTemplateStore — the persistence port for email templates.
 * (RFC 0002 §3.1 — no schema is imposed; `./schema/*` defines the row shape.)
 */

import type { EmailTemplate, PluginTenantScope } from "@honocube/contracts";
import { tagMemoryStore } from "@honocube/contracts";
import { tenantScopeMatches, assertTenantCreateAllowed } from "@honocube/contracts";

export interface EmailTemplateStore {
  // Every operation takes an explicit tenant scope (C4): another
  // tenant's template reads as absent (render/send 404), upserting
  // over another tenant's id throws 409, delete is scoped.
  list(scope: PluginTenantScope, filter?: { category?: string; locale?: string }): EmailTemplate[] | Promise<EmailTemplate[]>;
  get(id: string, scope: PluginTenantScope): (EmailTemplate | undefined) | Promise<EmailTemplate | undefined>;
  upsert(template: EmailTemplate, scope?: PluginTenantScope): EmailTemplate | Promise<EmailTemplate>;
  delete(id: string, scope: PluginTenantScope): boolean | Promise<boolean>;
}

export function createMemoryEmailTemplateStore(
  initial: EmailTemplate[] = []
): EmailTemplateStore {
  const templates = new Map<string, EmailTemplate>();
  for (const t of initial) templates.set(t.id, { ...t });

  return tagMemoryStore({
    list(scope, filter) {
      let items = Array.from(templates.values()).filter((t) =>
        tenantScopeMatches(scope, t.tenantId)
      );
      if (filter?.category) items = items.filter((t) => t.category === filter.category);
      if (filter?.locale) items = items.filter((t) => t.locale === filter.locale);
      return items;
    },
    get(id, scope) {
      const item = templates.get(id);
      return item && tenantScopeMatches(scope, item.tenantId) ? item : undefined;
    },
    upsert(template, scope) {
      const existing = templates.get(template.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), template.tenantId, scope);
      const item: EmailTemplate = {
        ...template,
        createdAt: template.createdAt ?? existing?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      };
      templates.set(item.id, item);
      return item;
    },
    delete(id, scope) {
      const existing = templates.get(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
      return templates.delete(id);
    },
  }, "email.store");
}
