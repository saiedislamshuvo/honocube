/**
 * Drizzle-backed TenantDomainStore (optional — import from
 * `@honocube/domains/drizzle`).
 *
 * Bring your own table: copy the per-dialect gist from the
 * feature-tables guide into your schema/migration (or declare it
 * with the shipped `./schema/*` factories), then pass `{ db, table }`.
 * Existing tables with different JS property names work via the
 * `columns` mapping; differing storage shapes via `transforms`.
 * Honocube never creates the table.
 *
 * The store port is trusted/operator-level by design (see store.ts):
 * tenant enforcement lives in the manager and plugin routes above it,
 * because host resolution and hydration need the full registry.
 * `save` upserts by id — `ON CONFLICT (id) DO UPDATE` on
 * SQLite/PostgreSQL. MySQL has no conflict target and
 * `ON DUPLICATE KEY UPDATE` fires on *either* unique key (id or
 * domain), so a domain race would overwrite another tenant's row;
 * the MySQL path therefore inserts, and on a duplicate-key error
 * updates only when the conflicting row is this id+domain, else
 * reports the conflict. Either way the unique index on the
 * normalized domain is the race-safe backstop, mapped to
 * `DomainError("DOMAIN_CONFLICT")`. The branch is feature-detected
 * on the insert builder, never dialect-sniffed.
 */

import { eq, or } from "drizzle-orm";
import { DomainError } from "@honocube/contracts";
import type { DomainMapping, TableAdapterOptions } from "@honocube/contracts";
import {
  createColumnMapper,
  shapeJsonForColumn,
  parseJsonColumn,
  shapeBooleanForColumn,
  parseBooleanColumn,
  shapeTimestampForColumn,
  parseTimestampColumn,
} from "@honocube/contracts";
import type { TenantDomainStore } from "./store.js";
import { normalizeDomain, normalizeHost } from "./normalize.js";

/** Canonical tenant-domain fields the adapter maps onto your table. */
export type TenantDomainField =
  | "id" | "domain" | "tenantId" | "type" | "status" | "isPrimary"
  | "verificationToken" | "dnsRecords" | "sslStatus" | "verifiedAt"
  | "createdAt" | "updatedAt" | "error"
  | "hostProvider" | "hostId" | "hostStatus";

export const TENANT_DOMAIN_FIELDS: readonly TenantDomainField[] = [
  "id", "domain", "tenantId", "type", "status", "isPrimary",
  "verificationToken", "dnsRecords", "sslStatus", "verifiedAt",
  "createdAt", "updatedAt", "error", "hostProvider", "hostId", "hostStatus",
];

export type DrizzleTenantDomainStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, TenantDomainField>;

/** Driver errors arrive wrapped (drizzle "Failed query: …" + cause). */
const errorText = (error: any): string => {
  const parts: string[] = [];
  let current = error;
  while (current) {
    parts.push(String(current?.message ?? current));
    current = current?.cause;
  }
  return parts.join(" ");
};

export function createDrizzleTenantDomainStore<TDb = any, TTable = any>(
  options: DrizzleTenantDomainStoreOptions<TDb, TTable>
): TenantDomainStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<TenantDomainField>({
    table,
    fields: TENANT_DOMAIN_FIELDS,
    // Host columns postdate the first gist: legacy tables without
    // them keep working (host fields simply do not persist).
    optionalFields: ["hostProvider", "hostId", "hostStatus"],
    columns: options.columns,
    transforms: options.transforms,
    owner: "tenant domain store",
  });
  const col = (field: TenantDomainField) => mapper.column(field) as any;

  const toValues = (mapping: DomainMapping) =>
    mapper.toDbValues({
      id: mapping.id,
      domain: normalizeDomain(mapping.domain),
      tenantId: String(mapping.tenantId),
      type: mapping.type,
      status: mapping.status,
      isPrimary: shapeBooleanForColumn(col("isPrimary"), mapping.isPrimary),
      verificationToken: mapping.verificationToken,
      dnsRecords: shapeJsonForColumn(col("dnsRecords"), mapping.dnsRecords),
      sslStatus: mapping.sslStatus,
      verifiedAt: shapeTimestampForColumn(col("verifiedAt"), mapping.verifiedAt ?? null),
      createdAt: shapeTimestampForColumn(col("createdAt"), mapping.createdAt),
      updatedAt: shapeTimestampForColumn(col("updatedAt"), mapping.updatedAt),
      error: mapping.error ?? null,
      hostProvider: mapping.hostProvider ?? null,
      hostId: mapping.hostId ?? null,
      hostStatus: mapping.hostStatus ?? null,
    });
  const fromRow = (row: any): DomainMapping => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      domain: r.domain as string,
      tenantId: r.tenantId as string,
      type: r.type as DomainMapping["type"],
      status: r.status as DomainMapping["status"],
      isPrimary: parseBooleanColumn(r.isPrimary) ?? false,
      verificationToken: r.verificationToken as string,
      dnsRecords: parseJsonColumn(r.dnsRecords) ?? [],
      sslStatus: r.sslStatus as DomainMapping["sslStatus"],
      verifiedAt: parseTimestampColumn(r.verifiedAt),
      createdAt: parseTimestampColumn(r.createdAt) as string,
      updatedAt: parseTimestampColumn(r.updatedAt) as string,
      error: (r.error as string | null) ?? undefined,
      hostProvider: (r.hostProvider as string | null) ?? undefined,
      hostId: (r.hostId as string | null) ?? undefined,
      hostStatus: (r.hostStatus as DomainMapping["hostStatus"] | null) ?? undefined,
    };
  };
  const store: TenantDomainStore = {
    async list() { return (await db.select().from(table)).map(fromRow); },
    async get(idOrDomain) {
      const host = normalizeHost(idOrDomain);
      const [row] = await db.select().from(table).where(
        host ? or(eq(col("id"), idOrDomain), eq(col("domain"), host)) : eq(col("id"), idOrDomain),
      ).limit(1);
      return row ? fromRow(row) : undefined;
    },
    async save(mapping) {
      const values = toValues(mapping);
      const domain = normalizeDomain(mapping.domain);
      // Friendly conflict first; the unique index on `domain` is the
      // race-safe enforcement and its violation maps to the same error.
      const existing = await store.get(domain);
      if (existing && existing.id !== mapping.id) {
        throw new DomainError("DOMAIN_CONFLICT", `Domain '${domain}' is already registered.`);
      }
      try {
        const insert = db.insert(table).values(values);
        if (typeof insert.onDuplicateKeyUpdate === "function") {
          // MySQL: plain insert, then update-by-id only if the
          // duplicate is this same mapping (see module doc).
          try {
            await insert;
          } catch (error: any) {
            if (!/duplicate/i.test(errorText(error))) throw error;
            const conflicting = await store.get(mapping.id);
            if (!conflicting || conflicting.domain !== domain) {
              throw new DomainError(
                "DOMAIN_CONFLICT",
                `Domain '${domain}' is already registered.`
              );
            }
            await db.update(table).set(values).where(eq(col("id"), mapping.id));
          }
        } else {
          await insert.onConflictDoUpdate({ target: col("id"), set: values });
        }
      } catch (error: any) {
        if (error instanceof DomainError) throw error;
        if (/unique|constraint|duplicate/i.test(errorText(error))) {
          throw new DomainError("DOMAIN_CONFLICT", `Domain '${domain}' is already registered.`);
        }
        throw error;
      }
      return mapping;
    },
    async delete(idOrDomain) {
      const mapping = await store.get(idOrDomain);
      if (!mapping) return false;
      await db.delete(table).where(eq(col("id"), mapping.id));
      return true;
    },
  };
  return store;
}
