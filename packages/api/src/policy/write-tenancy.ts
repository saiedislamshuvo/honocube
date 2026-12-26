import { ApiError } from "../utils/errors.js";
import { applyWriteTenant as applyTenantContract } from "@honocube/contracts";
import type { ResolvedTenancyContext } from "../policy/tenancy.js";

/** API's error-envelope adapter for the dependency-free membership policy. */
export function applyWriteTenant(data: Record<string, any>, tenancy: ResolvedTenancyContext): void {
  applyTenantContract(data, tenancy, (code, message) =>
    new ApiError(code === "TENANT_ACCESS_DENIED" ? 403 : 400, code, message)
  );
}
