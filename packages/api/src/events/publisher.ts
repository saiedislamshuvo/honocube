import type { Context } from "hono";
import type { ResolvedTenancyContext } from "../tenancy/index.js";

/**
 * Builds the event publisher for a resource. Mutation events are sanitized
 * through the response projector (FLAC/hidden fields) and carry server-derived
 * tenant identity; the server-side `onEvent` callback receives the raw record
 * and application context.
 */
export function createEventPublisher(
  globalConfig: any,
  config: any,
  finalize: (
    row: any,
    appContext: any,
    localConfig?: any,
    c?: Context,
    method?: "list" | "detail",
    tenancy?: ResolvedTenancyContext
  ) => Promise<any>
) {
  const emitEvent = async (
    appContext: any,
    type: any,
    data?: any,
    ids?: (string | number)[],
    tenancy?: ResolvedTenancyContext,
    c?: Context
  ) => {
    const eventData = data === undefined ? undefined : await finalize(data, appContext, config, c, "detail", tenancy);
    if (globalConfig?.eventBus) {
      const tenantIds = tenancy?.isTenancyActive && !tenancy.isBypassed && tenancy.tenantVal != null && tenancy.tenantVal !== ""
        ? (Array.isArray(tenancy.tenantVal) ? tenancy.tenantVal : [tenancy.tenantVal]).map(String)
        : undefined;
      globalConfig.eventBus.publish({
        type,
        resource: config.name,
        data: eventData,
        ids,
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
