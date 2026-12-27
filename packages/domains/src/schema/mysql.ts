/**
 * MySQL table factory for tenant domain mappings.
 * The single column contract — `schema/mysql.sql` and the docs gist
 * are generated from this factory (scripts/generate-table-gists.mjs).
 * The normalized domain is varchar(255) so the unique index is
 * MySQL-valid (never TEXT PRIMARY KEY / indexed TEXT).
 * Instant columns are `datetime(3)`, never `timestamp`: the canonical
 * value is a UTC ISO instant, and MySQL TIMESTAMP converts through
 * the session time zone, caps at 2038, and (without fsp) drops
 * milliseconds — all live-verified. DATETIME(3) stores the UTC wall
 * time Drizzle's date-mode mapper writes/reads, ms-exact, to 9999.
 */

import {
  mysqlTable,
  varchar,
  text,
  boolean,
  json,
  datetime,
  index,
  uniqueIndex,
} from "drizzle-orm/mysql-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareTenantDomainTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("tenant_domains", nameOrOptions, options);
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
    verifiedAt: datetime("verified_at", { fsp: 3 }),
    createdAt: datetime("created_at", { fsp: 3 }).notNull(),
    updatedAt: datetime("updated_at", { fsp: 3 }).notNull(),
    hostProvider: varchar("host_provider", { length: 64 }),
    hostId: varchar("host_id", { length: 191 }),
    hostStatus: varchar("host_status", { length: 32 }),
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
