/**
 * Org domain pack — multi-company holding hierarchy and master-data sync.
 * (RFC 0003 Phase 5.3.)
 */

export { CompanyHierarchyTree } from "./company-hierarchy-tree.js";
export { MasterDataSyncDialog } from "./master-data-sync-dialog.js";
export type { CompanyHierarchyTreeProps, MasterDataSyncDialogProps } from "../types.js";
export {
  buildCompanyTree,
  getSubsidiaryIds,
  getAncestorCompanyIds,
  isDescendantCompany,
  flattenCompanyTree,
} from "./hierarchy.js";
export type {
  Company,
  CompanyTreeNode,
  MasterDataSyncOptions,
  MasterDataSyncResult,
} from "./hierarchy.js";
