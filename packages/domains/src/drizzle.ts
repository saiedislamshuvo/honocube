import { eq, or } from "drizzle-orm";
import { DomainError } from "@honocube/contracts";
import type { DomainMapping } from "@honocube/contracts";
import type { TenantDomainStore } from "./store.js";
import { normalizeDomain, normalizeHost } from "./normalize.js";

export function createDrizzleTenantDomainStore(options: { db: any; table: any }): TenantDomainStore {
  const { db, table } = options;
  const toRow = (mapping: DomainMapping) => ({
    id: mapping.id,
    domain: normalizeDomain(mapping.domain),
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
      const host = normalizeHost(idOrDomain);
      const [row] = await db.select().from(table).where(
        host ? or(eq(table.id, idOrDomain), eq(table.domain, host)) : eq(table.id, idOrDomain),
      ).limit(1);
      return row ? fromRow(row) : undefined;
    },
    async save(mapping) {
      const row = toRow(mapping);
      // Friendly conflict first; the unique index on `domain` is the
      // race-safe enforcement and its violation maps to the same error.
      const existing = await store.get(row.domain);
      if (existing && existing.id !== mapping.id) {
        throw new DomainError("DOMAIN_CONFLICT", `Domain '${row.domain}' is already registered.`);
      }
      try {
        await db.insert(table).values(row).onConflictDoUpdate({
          target: table.id,
          set: row,
        });
      } catch (error: any) {
        if (/unique|constraint/i.test(String(error?.message ?? error))) {
          throw new DomainError("DOMAIN_CONFLICT", `Domain '${row.domain}' is already registered.`);
        }
        throw error;
      }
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
