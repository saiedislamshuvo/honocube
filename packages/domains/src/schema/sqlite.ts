import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";

export function declareTenantDomainTable(name = "tenant_domains") {
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    domain: text("domain").notNull().unique(),
    tenantId: text("tenant_id").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull(),
    isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
    verificationToken: text("verification_token").notNull(),
    dnsRecords: text("dns_records").notNull(), // JSON
    sslStatus: text("ssl_status").notNull(),
    verifiedAt: text("verified_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    error: text("error"),
  });
}
