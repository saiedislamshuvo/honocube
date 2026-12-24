/**
 * Drizzle-backed EmailTemplateStore (optional — import from
 * `@honocube/email/drizzle`).
 *
 * Bring your own table: copy the per-dialect gist from the
 * feature-tables guide into your schema/migration (or declare it
 * with the shipped `./schema/*` factories), then pass `{ db, table }`.
 * Existing tables with different JS property names work via the
 * `columns` mapping; differing storage shapes via `transforms`.
 * Honocube never creates the table.
 *
 * JSON fields (`translations`, `tokens`) are native values in
 * `jsonb`/`json` columns and JSON text in text columns; `active` is
 * a boolean except plain-integer columns; `createdAt`/`updatedAt`
 * are epoch milliseconds (`bigint` mode-number on PostgreSQL/MySQL).
 * `layoutId` is an external reference to an operator-owned layout —
 * there is no layouts table and the id is never validated here.
 * Reads tolerate legacy rows.
 */

import { eq, and, or, isNull } from "drizzle-orm";
import type {
  EmailTemplate,
  PluginTenantScope,
  TableAdapterOptions,
} from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  assertTenantCreateAllowed,
  createColumnMapper,
  shapeJsonForColumn,
  parseJsonColumn,
  shapeBooleanForColumn,
  parseBooleanColumn,
  shapeEpochMsForColumn,
  parseEpochMsColumn,
} from "@honocube/contracts";
import type { EmailTemplateStore } from "./store.js";

/** Canonical email-template fields the adapter maps onto your table. */
export type EmailTemplateField =
  | "id" | "name" | "description" | "category" | "subject" | "previewText"
  | "bodyHtml" | "bodyText" | "locale" | "translations" | "tokens"
  | "senderName" | "senderEmail" | "replyTo" | "layoutId" | "active"
  | "tenantId" | "createdAt" | "updatedAt";

export const EMAIL_TEMPLATE_FIELDS: readonly EmailTemplateField[] = [
  "id", "name", "description", "category", "subject", "previewText",
  "bodyHtml", "bodyText", "locale", "translations", "tokens",
  "senderName", "senderEmail", "replyTo", "layoutId", "active",
  "tenantId", "createdAt", "updatedAt",
];

export type DrizzleEmailTemplateStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, EmailTemplateField>;

const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};

export function createDrizzleEmailTemplateStore<TDb = any, TTable = any>(
  options: DrizzleEmailTemplateStoreOptions<TDb, TTable>
): EmailTemplateStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<EmailTemplateField>({
    table,
    fields: EMAIL_TEMPLATE_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "email template store",
  });
  const col = (field: EmailTemplateField) => mapper.column(field) as any;
  const tenantCond = (scope: PluginTenantScope) =>
    tenantScopeCondition(scope, col("tenantId"), { eq, or, isNull });

  const toValues = (t: EmailTemplate) =>
    mapper.toDbValues({
      id: t.id,
      name: t.name,
      description: t.description ?? null,
      category: t.category,
      subject: t.subject,
      previewText: t.previewText ?? null,
      bodyHtml: t.bodyHtml,
      bodyText: t.bodyText ?? null,
      locale: t.locale ?? null,
      translations: shapeJsonForColumn(col("translations"), t.translations ?? null),
      tokens: shapeJsonForColumn(col("tokens"), t.tokens ?? null),
      senderName: t.senderName ?? null,
      senderEmail: t.senderEmail ?? null,
      replyTo: t.replyTo ?? null,
      layoutId: t.layoutId ?? null,
      active: shapeBooleanForColumn(col("active"), t.active),
      tenantId: t.tenantId ?? null,
      createdAt: shapeEpochMsForColumn(col("createdAt"), t.createdAt ?? null),
      updatedAt: shapeEpochMsForColumn(col("updatedAt"), t.updatedAt ?? null),
    });
  const fromRow = (row: any): EmailTemplate => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      name: r.name as string,
      description: (r.description as string | null) ?? undefined,
      category: r.category as EmailTemplate["category"],
      subject: r.subject as string,
      previewText: (r.previewText as string | null) ?? undefined,
      bodyHtml: r.bodyHtml as string,
      bodyText: (r.bodyText as string | null) ?? undefined,
      locale: (r.locale as string | null) ?? undefined,
      translations: parseJsonColumn(r.translations),
      tokens: parseJsonColumn(r.tokens),
      senderName: (r.senderName as string | null) ?? undefined,
      senderEmail: (r.senderEmail as string | null) ?? undefined,
      replyTo: (r.replyTo as string | null) ?? undefined,
      layoutId: (r.layoutId as string | null) ?? undefined,
      active: parseBooleanColumn(r.active) ?? false,
      tenantId: (r.tenantId as string | null) ?? undefined,
      createdAt: parseEpochMsColumn(r.createdAt),
      updatedAt: parseEpochMsColumn(r.updatedAt),
    };
  };
  const getRaw = async (id: string) => {
    const [row] = await db.select().from(table).where(eq(col("id"), id)).limit(1);
    return row ? fromRow(row) : undefined;
  };
  const store: EmailTemplateStore = {
    async list(scope, filter) {
      // Category/locale equality in SQL (perf B); JS filters as backstop.
      const conds: any[] = [tenantCond(scope)];
      if (filter?.category) conds.push(eq(col("category"), filter.category));
      if (filter?.locale) conds.push(eq(col("locale"), filter.locale));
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
        .where(andAll([eq(col("id"), id), tenantCond(scope)]))
        .limit(1);
      const item = row ? fromRow(row) : undefined;
      return item && tenantScopeMatches(scope, item.tenantId) ? item : undefined;
    },
    async upsert(template, scope) {
      const existing = await getRaw(template.id);
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), template.tenantId, scope);
      const item = { ...template, updatedAt: Date.now(), createdAt: template.createdAt ?? existing?.createdAt ?? Date.now() };
      if (existing) await db.update(table).set(toValues(item)).where(eq(col("id"), template.id));
      else await db.insert(table).values(toValues(item));
      return item;
    },
    async delete(id, scope) {
      if (!(await store.get(id, scope))) return false;
      await db.delete(table).where(andAll([eq(col("id"), id), tenantCond(scope)]));
      return true;
    },
  };
  return store;
}
