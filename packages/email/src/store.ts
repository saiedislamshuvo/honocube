/**
 * EmailTemplateStore — the persistence port for email templates.
 * (RFC 0002 §3.1 — no schema is imposed; `./schema/*` defines the row shape.)
 */

import type { EmailTemplate } from "@honocube/contracts";

export interface EmailTemplateStore {
  list(filter?: { category?: string; locale?: string }): EmailTemplate[] | Promise<EmailTemplate[]>;
  get(id: string): (EmailTemplate | undefined) | Promise<EmailTemplate | undefined>;
  upsert(template: EmailTemplate): EmailTemplate | Promise<EmailTemplate>;
  delete(id: string): boolean | Promise<boolean>;
}

export function createMemoryEmailTemplateStore(
  initial: EmailTemplate[] = []
): EmailTemplateStore {
  const templates = new Map<string, EmailTemplate>();
  for (const t of initial) templates.set(t.id, { ...t });

  return {
    list(filter) {
      let items = Array.from(templates.values());
      if (filter?.category) items = items.filter((t) => t.category === filter.category);
      return items;
    },
    get(id) {
      return templates.get(id);
    },
    upsert(template) {
      const item: EmailTemplate = { ...template, updatedAt: Date.now() };
      templates.set(item.id, item);
      return item;
    },
    delete(id) {
      return templates.delete(id);
    },
  };
}
