export * from "./base-manager.js";
import { createDomainManager } from "./base-manager.js";
import type { DomainManager, DomainManagerOptions, DomainMapping } from "@honocube/contracts";
import type { TenantDomainStore } from "./store.js";

export interface PersistentDomainManagerOptions extends DomainManagerOptions {
  store: TenantDomainStore;
}

export interface PersistentDomainManager extends Omit<DomainManager, "registerDomain" | "removeDomain" | "setPrimaryDomain"> {
  registerDomain(params: Parameters<DomainManager["registerDomain"]>[0]): Promise<DomainMapping>;
  removeDomain(domainOrId: string): Promise<boolean>;
  setPrimaryDomain(tenantId: string | number, domainOrId: string): Promise<DomainMapping | undefined>;
  hydrate(): Promise<void>;
}

/** Hydrated registry. Sync host resolution reads this awaited state snapshot. */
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
      // Validate/create at once from the known current snapshot.
      const mapping = manager.registerDomain(params);
      await store.save(mapping);
      // Persist other demoted primaries alongside a newly registered primary.
      if (mapping.isPrimary) {
        for (const sibling of manager.listDomains(params.tenantId)) await store.save(sibling);
      }
      return mapping;
    },
    getDomain: (idOrDomain) => manager.getDomain(idOrDomain),
    listDomains: (tenantId) => manager.listDomains(tenantId),
    verifyDomain: async (domainOrId) => {
      const result = await manager.verifyDomain(domainOrId);
      await store.save(result.mapping);
      return result;
    },
    removeDomain: async (domainOrId) => {
      if (!manager.getDomain(domainOrId)) return false;
      await store.delete(domainOrId);
      manager.removeDomain(domainOrId);
      return true;
    },
    setPrimaryDomain: async (tenantId, domainOrId) => {
      const mapping = manager.setPrimaryDomain(tenantId, domainOrId);
      if (!mapping) return undefined;
      for (const sibling of manager.listDomains(tenantId)) await store.save(sibling);
      return mapping;
    },
    resolveTenantFromHost: (host) => manager.resolveTenantFromHost(host),
    extractSubdomain: (host) => manager.extractSubdomain(host),
    isReservedSubdomain: (subdomain) => manager.isReservedSubdomain(subdomain),
    clear: () => manager.clear(),
  };
  await hydrate();
  return facade;
}
