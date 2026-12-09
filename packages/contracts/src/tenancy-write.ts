/**
 * Scalar tenant membership/stamping shared by kernel and import modules.
 * The generic resolved tenancy shape stays transport- and ORM-independent.
 */
export interface TenantWriteContext {
  isTenancyActive: boolean;
  isBypassed: boolean;
  tenantVal?: string | number | Array<string | number> | null;
  tenantField: string;
}

export type TenantPolicyError = (code: "TENANT_ACCESS_DENIED" | "TENANT_REQUIRED", message: string) => Error;

export function assertWriteTenant(
  value: unknown,
  tenancy: TenantWriteContext,
  createError: TenantPolicyError,
): void {
  if (!tenancy.isTenancyActive || tenancy.isBypassed || tenancy.tenantVal === undefined || tenancy.tenantVal === null) return;
  if (value === undefined || value === null || value === "") return;
  const members = Array.isArray(tenancy.tenantVal) ? tenancy.tenantVal : [tenancy.tenantVal];
  if (!members.includes(value as string | number)) {
    throw createError("TENANT_ACCESS_DENIED", "You do not have access to the specified tenant.");
  }
}

export function applyWriteTenant(
  row: Record<string, unknown>,
  tenancy: TenantWriteContext,
  createError: TenantPolicyError,
): void {
  if (!tenancy.isTenancyActive || tenancy.isBypassed) return;
  assertWriteTenant(row[tenancy.tenantField], tenancy, createError);
  if (tenancy.tenantVal === undefined || tenancy.tenantVal === null) return;
  if (Array.isArray(tenancy.tenantVal)) {
    if (row[tenancy.tenantField] === undefined && tenancy.tenantVal.length === 1) {
      row[tenancy.tenantField] = tenancy.tenantVal[0];
    } else if (row[tenancy.tenantField] === undefined) {
      throw createError("TENANT_REQUIRED", "Tenant identifier is ambiguous; please specify tenant in payload.");
    }
  } else {
    row[tenancy.tenantField] = tenancy.tenantVal;
  }
}
