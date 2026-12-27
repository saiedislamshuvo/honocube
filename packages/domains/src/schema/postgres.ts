/**
 * PostgreSQL table factory for tenant domain mappings.
 * The single column contract — `schema/postgres.sql` and the docs gist
 * are generated from this factory (scripts/generate-table-gists.mjs).
 */

import {
  pgTable,
  text,
  boolean,
  jsonb,
  timestamp,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import {
  resolveTableName,
  type TableNameOptions,
} from "@honocube/contracts";

export function declareTenantDomainTable(
  nameOrOptions?: string | TableNameOptions,
  options?: TableNameOptions
) {
  const name = resolveTableName("tenant_domains", nameOrOptions, options);
  return pgTable(name, {
    id: text("id").primaryKey(),
    domain: text("domain").notNull(), // normalized; unique index below
    tenantId: text("tenant_id").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull(),
    isPrimary: boolean("is_primary").notNull().default(false),
    verificationToken: text("verification_token").notNull(),
    dnsRecords: jsonb("dns_records").notNull(),
    sslStatus: text("ssl_status").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true, mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull(),
    hostProvider: text("host_provider"),
    hostId: text("host_id"),
    hostStatus: text("host_status"),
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
