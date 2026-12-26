import type { Context } from "hono";
import type { ResolvedTenancyContext } from "../policy/tenancy.js";

/**
 * Builds the event publisher for a resource.
 *
 * Bus events are ids-only (P0.3 / C5): `{ type, resource, ids, tenant… }`
 * with no record body. Projecting with the WRITER's context leaked
 * FLAC/hidden-adjacent fields to same-tenant subscribers who could never
 * read them via list/detail, and row scope was never evaluated per
 * subscriber. Clients refetch through detail policy, which applies the
 * subscriber's own authorization. The server-side `onEvent` callback is
 * trusted application code and still receives the raw record.
 */
export function createEventPublisher(globalConfig: any, config: any) {
  const emitEvent = async (
    appContext: any,
    type: any,
    data?: any,
    ids?: (string | number)[],
    tenancy?: ResolvedTenancyContext,
    _c?: Context
  ) => {
    if (globalConfig?.eventBus) {
      const tenantIds = tenancy?.isTenancyActive && !tenancy.isBypassed && tenancy.tenantVal != null && tenancy.tenantVal !== ""
        ? (Array.isArray(tenancy.tenantVal) ? tenancy.tenantVal : [tenancy.tenantVal]).map(String)
        : undefined;
      const eventIds = ids ?? (data && typeof data === "object" && data.id !== undefined ? [data.id] : undefined);
      globalConfig.eventBus.publish({
        type,
        resource: config.name,
        ids: eventIds,
        ...(tenantIds ? {
          tenantIds,
          ...(tenantIds.length === 1 ? { tenantId: tenantIds[0] } : {}),
        } : {}),
        ...(tenancy?.isTenancyActive ? { tenantBypassed: tenancy.isBypassed } : {}),
      });
    }

    if (globalConfig?.onEvent) {
      await globalConfig.onEvent({
        type,
        resource: config.name,
        data,
        ids,
        appContext
      });
    }
  };

  return { emitEvent };
}
