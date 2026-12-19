/**
 * Subscriber-cap guard for the realtime event streams.
 *
 * Tenant/type visibility filtering lives in exactly one place — the
 * event bus (`realtime/event-bus.ts`), which precomputes allow-sets
 * at subscribe time — and bus events are constructed ids-only by the
 * publisher (`events/publisher.ts`). Earlier duplicates of both rules
 * (`matchesTenantFilter`, `matchesRealtimeFilter`, `toIdsOnlyEvent`)
 * were removed: they were called from nowhere, were not part of the
 * public index, and a second implementation of a tenant-visibility
 * rule is a divergence risk. Behaviour is asserted on the live bus
 * and publisher paths in tests/risk-targets/auth-events.test.ts.
 */

/** Whether the bus is at its subscriber cap (custom buses may not report). */
export function subscriberCapReached(eventBus: any, maxSubscribers: number): boolean {
  return (
    typeof eventBus?.subscriberCount === "function" &&
    eventBus.subscriberCount() >= maxSubscribers
  );
}
