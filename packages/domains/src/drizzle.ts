import { eq, or } from "drizzle-orm";
import type { DomainMapping } from "@honocube/contracts";
import type { TenantDomainStore } from "./store.js";

export function createDrizzleTenantDomainStore(options: { db: any; table: any }): TenantDomainStore {
  const { db, table } = options;
  const toRow = (mapping: DomainMapping) => ({
    id: mapping.id,
    domain: mapping.domain.toLowerCase(),
    tenantId: String(mapping.tenantId),
    type: mapping.type,
    status: mapping.status,
    isPrimary: mapping.isPrimary,
    verificationToken: mapping.verificationToken,
    dnsRecords: JSON.stringify(mapping.dnsRecords),
    sslStatus: mapping.sslStatus,
    verifiedAt: mapping.verifiedAt ?? null,
    createdAt: mapping.createdAt,
    updatedAt: mapping.updatedAt,
    error: mapping.error ?? null,
  });
  const fromRow = (row: any): DomainMapping => ({
    id: row.id,
    domain: row.domain,
    tenantId: row.tenantId,
    type: row.type,
    status: row.status,
    isPrimary: Boolean(row.isPrimary),
    verificationToken: row.verificationToken,
    dnsRecords: JSON.parse(row.dnsRecords),
    sslStatus: row.sslStatus,
    verifiedAt: row.verifiedAt ?? undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    error: row.error ?? undefined,
  });
  const store: TenantDomainStore = {
    async list() { return (await db.select().from(table)).map(fromRow); },
    async get(idOrDomain) {
      const [row] = await db.select().from(table).where(
        or(eq(table.id, idOrDomain), eq(table.domain, idOrDomain.toLowerCase())),
      ).limit(1);
      return row ? fromRow(row) : undefined;
    },
    async save(mapping) {
      await db.insert(table).values(toRow(mapping)).onConflictDoUpdate({
        target: table.id,
        set: toRow(mapping),
      });
      return mapping;
    },
    async delete(idOrDomain) {
      if (!(await store.get(idOrDomain))) return false;
      const mapping = (await store.get(idOrDomain))!;
      await db.delete(table).where(eq(table.id, mapping.id));
      return true;
    },
  };
  return store;
}
