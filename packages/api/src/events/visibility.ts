import type { RealtimeEvent } from "@honocube/contracts";
import type { EventBusSubscriptionFilter } from "../types.js";

/**
 * Whether a subscriber's filter matches an event's tenant context. A filter
 * wins only when its allowed set contains at least one of the event's tenant
 * ids. Used by the global event stream guard after authorization to prevent a
 * combined subscription from widening visibility across selected resources.
 */
export function matchesTenantFilter(event: RealtimeEvent, filter: EventBusSubscriptionFilter): boolean {
  if (!filter.tenantFilterRequired && !filter.tenantId && !filter.tenantIds?.length) return true;
  const eventIds = event.tenantIds ?? (event.tenantId != null ? [event.tenantId] : undefined);
  const allowed = filter.tenantIds ?? (filter.tenantId != null ? [filter.tenantId] : []);
  if (!eventIds || event.tenantBypassed === true || allowed.length === 0) return false;
  return allowed.some((id) => eventIds!.includes(id));
}

/**
 * Filters a resource event stream through a per-resource authorization filter.
 * `types` restricts the kinds of operations a subscriber will see.
 */
export function matchesRealtimeFilter(event: RealtimeEvent, filter: EventBusSubscriptionFilter): boolean {
  if (filter.type && Array.isArray(filter.type) && !filter.type.includes(event.type) && !filter.type.includes("*")) return false;
  return matchesTenantFilter(event, filter);
}

/**
 * Ids-only shape for kernel mutation events (C5): strip any record body,
 * keeping identity and tenant routing. The publisher already emits this
 * shape; this is the shared guard for other kernel emit sites.
 */
export function toIdsOnlyEvent(event: RealtimeEvent): RealtimeEvent {
  const { data, ...rest } = event as RealtimeEvent & { data?: unknown };
  const ids = rest.ids ?? (data && typeof data === "object" && (data as any).id !== undefined
    ? [(data as any).id]
    : undefined);
  return { ...rest, ids } as RealtimeEvent;
}

/** Whether the bus is at its subscriber cap (custom buses may not report). */
export function subscriberCapReached(eventBus: any, maxSubscribers: number): boolean {
  return (
    typeof eventBus?.subscriberCount === "function" &&
    eventBus.subscriberCount() >= maxSubscribers
  );
}
