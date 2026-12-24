import type { DomainMapping } from "@honocube/contracts";

/**
 * TenantDomainStore — the persistence port for domain mappings.
 *
 * Trusted/operator-level by design (table-ports Phase 3 decision):
 * methods take no tenant scope, because host resolution
 * (`resolveTenantFromHost`) and manager hydration need the full
 * registry before any tenant is known. Tenant enforcement lives
 * above the port — the manager checks ownership on
 * verify/remove/primary, plugin routes require the caller's tenant
 * and strip verification tokens — and the unique index on the
 * normalized domain makes cross-tenant registration conflict at the
 * store. Never expose a store implementation directly to tenant
 * code; it can list every tenant's mappings (tokens included).
 */
export interface TenantDomainStore {
  list(): DomainMapping[] | Promise<DomainMapping[]>;
  get(idOrDomain: string): DomainMapping | undefined | Promise<DomainMapping | undefined>;
  save(mapping: DomainMapping): DomainMapping | Promise<DomainMapping>;
  delete(idOrDomain: string): boolean | Promise<boolean>;
}
