import { eq, and, or, isNull } from "drizzle-orm";
import type { EmailTemplate, PluginTenantScope } from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  assertTenantCreateAllowed,
} from "@honocube/contracts";

const tenantCond = (scope: PluginTenantScope, column: any) =>
  column ? tenantScopeCondition(scope, column, { eq, or, isNull }) : undefined;
const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};
import type { EmailTemplateStore } from "./store.js";

export function createDrizzleEmailTemplateStore(options: { db: any; table: any }): EmailTemplateStore {
  const { db, table } = options;
  const toRow = (t: EmailTemplate) => ({
    id: t.id,
    name: t.name,
    description: t.description ?? null,
    category: t.category,
    subject: t.subject,
    previewText: t.previewText ?? null,
    bodyHtml: t.bodyHtml,
    bodyText: t.bodyText ?? null,
    locale: t.locale ?? null,
    translations: t.translations ? JSON.stringify(t.translations) : null,
    tokens: t.tokens ? JSON.stringify(t.tokens) : null,
    senderName: t.senderName ?? null,
    senderEmail: t.senderEmail ?? null,
    replyTo: t.replyTo ?? null,
    layoutId: t.layoutId ?? null,
    active: t.active,
    tenantId: t.tenantId ?? null,
    createdAt: t.createdAt ?? null,
    updatedAt: t.updatedAt ?? null,
  });
  const fromRow = (r: any): EmailTemplate => ({
    id: r.id,
    name: r.name,
    description: r.description ?? undefined,
    category: r.category,
    subject: r.subject,
    previewText: r.previewText ?? undefined,
    bodyHtml: r.bodyHtml,
    bodyText: r.bodyText ?? undefined,
    locale: r.locale ?? undefined,
    translations: r.translations ? JSON.parse(r.translations) : undefined,
    tokens: r.tokens ? JSON.parse(r.tokens) : undefined,
    senderName: r.senderName ?? undefined,
    senderEmail: r.senderEmail ?? undefined,
    replyTo: r.replyTo ?? undefined,
    layoutId: r.layoutId ?? undefined,
    active: Boolean(r.active),
    tenantId: r.tenantId ?? undefined,
    createdAt: r.createdAt ?? undefined,
    updatedAt: r.updatedAt ?? undefined,
  });
  const getRaw = async (id: string) => {
    const [row] = await db.select().from(table).where(eq(table.id, id)).limit(1);
    return row ? fromRow(row) : undefined;
  };
  const store: EmailTemplateStore = {
    async list(scope, filter) {
      // Category/locale equality in SQL (perf B); JS filters as backstop.
      const conds: any[] = [tenantCond(scope, table.tenantId)];
      if (filter?.category) conds.push(eq(table.category, filter.category));
      if (filter?.locale) conds.push(eq(table.locale, filter.locale));
      let query = db.select().from(table).$dynamic();
      const cond = andAll(conds);
      if (cond) query = query.where(cond);
      let items = (await query).map(fromRow).filter((t: EmailTemplate) =>
        tenantScopeMatches(scope, t.tenantId)
      );
      if (filter?.category) items = items.filter((t: EmailTemplate) => t.category === filter.category);
      if (filter?.locale) items = items.filter((t: EmailTemplate) => t.locale === filter.locale);
      return items;
    },
    async get(id, scope) {
      const [row] = await db
        .select()
        .from(table)
        .where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]))
        .limit(1);
      const item = row ? fromRow(row) : undefined;
      return item && tenantScopeMatches(scope, item.tenantId) ? item : undefined;
    },
    async upsert(template, scope) {
      const existing = await getRaw(template.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), template.tenantId, scope);
      const item = { ...template, updatedAt: Date.now(), createdAt: template.createdAt ?? existing?.createdAt ?? Date.now() };
      if (existing) await db.update(table).set(toRow(item)).where(eq(table.id, template.id));
      else await db.insert(table).values(toRow(item));
      return item;
    },
    async delete(id, scope) {
      if (!(await store.get(id, scope))) return false;
      await db.delete(table).where(andAll([eq(table.id, id), tenantCond(scope, table.tenantId)]));
      return true;
    },
  };
  return store;
}
