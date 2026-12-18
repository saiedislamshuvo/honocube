import type { Context } from "hono";
import { ApiError } from "../utils/errors.js";
import type { TenancyValue } from "../types.js";
import type { DatabaseAdapter } from "../adapters/base.js";

export interface ResolvedTenancyContext {
  isTenancyActive: boolean;
  isBypassed: boolean;
  tenantVal?: TenancyValue;
  /** Hierarchy-expanded readable tenants (parent/subsidiary), when wider than tenantVal. */
  readableTenants?: TenancyValue;
  tenantField: string;
  tenantCondition?: any;
  writeTenantCondition?: any;
}

/**
 * Builds the tenancy resolver and row-scope predicate builders for a resource.
 * The returned functions capture the app/resource config; every call site gets
 * the same enforcement, whether it is a read, a write, or a nested relation.
 */
export function createTenancyResolver(globalConfig: any, config: any) {
  const resolveTenancyContext = async (
    c: Context,
    appContext: any,
    adapter: DatabaseAdapter<any, any, any>
  ): Promise<ResolvedTenancyContext> => {
    const isSkipped =
      config.tenancy === false ||
      (typeof config.tenancy === "object" && config.tenancy?.skip === true);

    if (isSkipped || !globalConfig?.tenancy) {
      return {
        isTenancyActive: false,
        isBypassed: true,
        tenantField: "tenantId",
      };
    }

    const tenantField =
      (typeof config.tenancy === "object" && config.tenancy?.field) ||
      globalConfig.tenancy.field ||
      "tenantId";

    let isBypassed = false;
    if (globalConfig.tenancy.bypass) {
      isBypassed = await globalConfig.tenancy.bypass(c, appContext);
    }

    if (isBypassed) {
      return {
        isTenancyActive: true,
        isBypassed: true,
        tenantField,
      };
    }

    let tenantVal = globalConfig.tenancy.resolve
      ? await globalConfig.tenancy.resolve(c, appContext)
      : undefined;

    // Host-Based Custom Domain & Subdomain Resolution (Issue #150)
    const domainManager =
      (config as any)?.domainManager ||
      (globalConfig as any)?.domainManager ||
      (globalConfig?.tenancy as any)?.domainManager;
    if ((tenantVal === undefined || tenantVal === null) && domainManager) {
      const host = c.req.header("x-forwarded-host") || c.req.header("host") || "";
      const domainResolution = await domainManager.resolveTenantFromHost(host);
      if (domainResolution?.tenantId !== null && domainResolution?.tenantId !== undefined) {
        tenantVal = domainResolution.tenantId;
      }
    }

    let shouldEnforce = globalConfig.tenancy.enforce ?? true;
    if (typeof shouldEnforce === "function") {
      shouldEnforce = shouldEnforce(c, appContext);
    }

    const isEmpty =
      tenantVal === undefined ||
      tenantVal === null ||
      tenantVal === "" ||
      (Array.isArray(tenantVal) && tenantVal.length === 0);

    if (isEmpty && shouldEnforce) {
      throw new ApiError(
        400,
        "TENANT_REQUIRED",
        globalConfig.tenancy.errorMessage || "Tenant identifier is required."
      );
    }

    let readableTenants: any = tenantVal;
    const hierarchy = globalConfig.tenancy.hierarchy;

    if (!isEmpty && hierarchy) {
      const inheritFromParent =
        (typeof config.tenancy === "object" && (config.tenancy.inheritFromParent || config.tenancy.masterData)) ||
        (hierarchy.allowHoldingInheritance && config.tenancy !== false);

      const isMasterData =
        typeof config.tenancy === "object" &&
        (config.tenancy.inheritFromParent || config.tenancy.masterData);
      const includeSubs = c.req.query("includeSubsidiaries") === "true";
      if (includeSubs && !isMasterData) {
        throw new ApiError(
          403,
          "SUBSIDIARY_EXPANSION_DENIED",
          "Subsidiary expansion is only available on declared master-data resources."
        );
      }

      const baseIds: (string | number)[] = (
        Array.isArray(tenantVal) ? tenantVal : [tenantVal]
      ).filter((id): id is string | number => id !== null && id !== undefined);

      if (includeSubs && hierarchy.authorizeSubsidiaryExpansion) {
        for (const tenantId of baseIds) {
          if (!(await hierarchy.authorizeSubsidiaryExpansion(tenantId, c, appContext))) {
            throw new ApiError(403, "SUBSIDIARY_EXPANSION_DENIED", "You are not authorized to include subsidiary tenants.");
          }
        }
      }

      const expandedTenants = new Set<string | number>(baseIds);

      if (inheritFromParent && hierarchy.getParentId) {
        for (const tid of baseIds) {
          const parents = await hierarchy.getParentId(tid, c, appContext);
          if (parents) {
            if (Array.isArray(parents)) {
              for (const p of parents) {
                if (p !== null && p !== undefined) expandedTenants.add(p);
              }
            } else {
              expandedTenants.add(parents);
            }
          }
        }
      }

      if (includeSubs && hierarchy.getSubsidiaryIds) {
        for (const tid of baseIds) {
          const subs = await hierarchy.getSubsidiaryIds(tid, c, appContext);
          if (subs && Array.isArray(subs)) {
            for (const s of subs) {
              if (s !== null && s !== undefined) expandedTenants.add(s);
            }
          }
        }
      }

      const initialCount = Array.isArray(tenantVal) ? tenantVal.length : 1;
      if (expandedTenants.size > initialCount) {
        readableTenants = Array.from(expandedTenants);
      }
    }

    let tenantCondition: any = undefined;
    let writeTenantCondition: any = undefined;
    if (!isEmpty) {
      const cols = adapter.getColumns(config.table as any) as any;
      const ops = adapter.getOperators();
      const col = cols[tenantField];
      if (!col) {
        throw new ApiError(
          500,
          "CONFIG_ERROR",
          `Resource '${config.name}' table does not have tenant column '${tenantField}'. Set tenancy: false on the resource to skip tenancy.`
        );
      }

      // Read tenant condition (expanded with holding/subsidiaries if applicable)
      if (Array.isArray(readableTenants)) {
        tenantCondition = readableTenants.length === 1 ? ops.eq(col, readableTenants[0]) : ops.inArray(col, readableTenants);
      } else {
        tenantCondition = ops.eq(col, readableTenants);
      }

      // Write tenant condition (strict isolation to prevent subsidiary modifying parent master records)
      if (Array.isArray(tenantVal)) {
        writeTenantCondition = tenantVal.length === 1 ? ops.eq(col, tenantVal[0]) : ops.inArray(col, tenantVal);
      } else {
        writeTenantCondition = ops.eq(col, tenantVal);
      }
    }

    return {
      isTenancyActive: true,
      isBypassed: false,
      tenantVal,
      readableTenants,
      tenantField,
      tenantCondition,
      writeTenantCondition,
    };
  };

  /**
   * Builds the conditions a row has to satisfy beyond its id: the soft-delete
   * filter and the row-level scope.
   *
   * The read paths apply the same two filters, so a row that does not match
   * them must not be writable either — otherwise a caller could update or
   * delete another user's row simply by guessing its id.
   */
  const buildConstraintConditions = (
    appContext: any,
    adapter: DatabaseAdapter<any, any, any>,
    tenantCondition?: any
  ) => {
    const cols = adapter.getColumns(config.table as any) as any;
    const ops = adapter.getOperators();
    const conditions: any[] = [];

    if (tenantCondition) {
      conditions.push(tenantCondition);
    }

    if (config.softDelete) {
      conditions.push(ops.isNull(cols[config.softDelete]));
    }

    if (config.scope) {
      const scoped = config.scope(cols, ops, appContext);
      if (scoped) conditions.push(scoped);
    }

    return conditions;
  };

  /**
   * Builds the predicate a single-record write has to satisfy: the row's id,
   * plus the soft-delete filter and the row-level scope.
   */
  const buildRecordPredicate = (
    id: string | number,
    appContext: any,
    adapter: DatabaseAdapter<any, any, any>,
    tenantCondition?: any
  ) => {
    const cols = adapter.getColumns(config.table as any) as any;
    const ops = adapter.getOperators();
    const conditions: any[] = [
      ops.eq(cols.id, id as any),
      ...buildConstraintConditions(appContext, adapter, tenantCondition),
    ];

    return conditions.length > 1 ? ops.and(...conditions) : conditions[0];
  };

  return { resolveTenancyContext, buildConstraintConditions, buildRecordPredicate };
}
