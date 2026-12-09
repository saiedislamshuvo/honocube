import type { DomainMapping } from "@honocube/contracts";

export interface TenantDomainStore {
  list(): DomainMapping[] | Promise<DomainMapping[]>;
  get(idOrDomain: string): DomainMapping | undefined | Promise<DomainMapping | undefined>;
  save(mapping: DomainMapping): DomainMapping | Promise<DomainMapping>;
  delete(idOrDomain: string): boolean | Promise<boolean>;
}
