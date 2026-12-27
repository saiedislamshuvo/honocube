export * from "./base-manager.js";
import { createDomainManager } from "./base-manager.js";
import type { DomainManager, DomainManagerOptions, DomainMapping } from "@honocube/contracts";
import type { TenantDomainStore } from "./store.js";

export interface PersistentDomainManagerOptions extends DomainManagerOptions {
  store: TenantDomainStore;
}

export interface PersistentDomainManager extends Omit<DomainManager, "registerDomain" | "removeDomain" | "verifyDomain" | "setPrimaryDomain" | "updateDomain"> {
  registerDomain(params: Parameters<DomainManager["registerDomain"]>[0]): Promise<DomainMapping>;
  verifyDomain(domainOrId: string, tenantId?: string | number): Promise<{ verified: boolean; mapping: DomainMapping; error?: string }>;
  removeDomain(domainOrId: string, tenantId?: string | number): Promise<boolean>;
  setPrimaryDomain(tenantId: string | number, domainOrId: string): Promise<DomainMapping | undefined>;
  updateDomain(mapping: DomainMapping): Promise<DomainMapping | undefined>;
  hydrate(): Promise<void>;
}

/**
 * Hydrated registry. Sync host resolution reads this awaited state
 * snapshot: mappings written by another instance are NOT visible
 * until `hydrate()` re-reads the store (hydration staleness is the
 * documented tradeoff for sync resolution). Call `hydrate()` on a
 * schedule / after external writes, or run a single writer.
 */
export async function createPersistentDomainManager(
  options: PersistentDomainManagerOptions,
): Promise<PersistentDomainManager> {
  const { store, ...baseOptions } = options;
  let manager = createDomainManager(baseOptions);

  async function hydrate() {
    const mappings = await store.list();
    manager = createDomainManager({ ...baseOptions, initialDomains: mappings });
  }

  const facade: PersistentDomainManager = {
    hydrate,
    registerDomain: async (params) => {
      // Validate/create at once from the known current snapshot. The
      // store's unique domain index is the race-safe backstop: if
      // another instance won the race, roll the in-memory mapping back
      // so this instance never resolves a domain it does not own.
      const mapping = manager.registerDomain(params);
      try {
        await store.save(mapping);
      } catch (error) {
        manager.removeDomain(mapping.id);
        throw error;
      }
      // Persist other demoted primaries alongside a newly registered primary.
      if (mapping.isPrimary) {
        for (const sibling of manager.listDomains(params.tenantId)) await store.save(sibling);
      }
      return mapping;
    },
    getDomain: (idOrDomain) => manager.getDomain(idOrDomain),
    listDomains: (tenantId) => manager.listDomains(tenantId),
    verifyDomain: async (domainOrId, tenantId) => {
      const result = await manager.verifyDomain(domainOrId, tenantId);
      await store.save(result.mapping);
      return result;
    },
    removeDomain: async (domainOrId, tenantId) => {
      const mapping = manager.getDomain(domainOrId);
      if (!mapping) return false;
      if (tenantId !== undefined && String(mapping.tenantId) !== String(tenantId)) return false;
      await store.delete(mapping.id);
      manager.removeDomain(mapping.id);
      return true;
    },
    setPrimaryDomain: async (tenantId, domainOrId) => {
      const mapping = manager.setPrimaryDomain(tenantId, domainOrId);
      if (!mapping) return undefined;
      for (const sibling of manager.listDomains(tenantId)) await store.save(sibling);
      return mapping;
    },
    updateDomain: async (mapping) => {
      const updated = manager.updateDomain(mapping);
      if (!updated) return undefined;
      await store.save(updated);
      return updated;
    },
    approveHost: (host) => manager.approveHost(host),
    resolveTenantFromHost: (host) => manager.resolveTenantFromHost(host),
    extractSubdomain: (host) => manager.extractSubdomain(host),
    isReservedSubdomain: (subdomain) => manager.isReservedSubdomain(subdomain),
    clear: () => manager.clear(),
  };
  await hydrate();
  return facade;
}
