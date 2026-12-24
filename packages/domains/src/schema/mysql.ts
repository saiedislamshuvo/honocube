/**
 * MySQL table factory for tenant domain mappings.
 * The single column contract — `schema/mysql.sql` and the docs gist
 * are generated from this factory (scripts/generate-table-gists.mjs).
 * The normalized domain is varchar(255) so the unique index is
 * MySQL-valid (never TEXT PRIMARY KEY / indexed TEXT).
 */

import {
  mysqlTable,
  varchar,
  text,
  boolean,
  json,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/mysql-core";

export function declareTenantDomainTable(name = "tenant_domains") {
  return mysqlTable(name, {
    id: varchar("id", { length: 64 }).primaryKey(),
    domain: varchar("domain", { length: 255 }).notNull(), // normalized; unique below
    tenantId: varchar("tenant_id", { length: 64 }).notNull(),
    type: varchar("type", { length: 32 }).notNull(),
    status: varchar("status", { length: 32 }).notNull(),
    isPrimary: boolean("is_primary").notNull().default(false),
    verificationToken: varchar("verification_token", { length: 191 }).notNull(),
    dnsRecords: json("dns_records").notNull(),
    sslStatus: varchar("ssl_status", { length: 32 }).notNull(),
    verifiedAt: timestamp("verified_at"),
    createdAt: timestamp("created_at").notNull(),
    updatedAt: timestamp("updated_at").notNull(),
    error: text("error"),
  }, (table) => [
    // Race-safe uniqueness of the normalized domain across all tenants
    // (C1): re-registering another tenant's domain conflicts at the
    // store level even when two instances race past the manager check.
    // Existing duplicate rows must be deduped before this index is added.
    uniqueIndex(`${name}_domain_unique`).on(table.domain),
    index(`${name}_tenant_idx`).on(table.tenantId),
  ]);
}

export type TenantDomainTable = ReturnType<typeof declareTenantDomainTable>;
