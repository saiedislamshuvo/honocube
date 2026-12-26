import { tagMemoryStore } from "@honocube/contracts";
import type {
  EventBus,
  EventBusSubscriber,
  EventBusSubscriptionFilter,
  RealtimeEvent,
} from "../types.js";

interface Subscription {
  seq: number;
  subscriber: EventBusSubscriber;
  /** Resource buckets this subscription sits in. */
  buckets: string[];
  /** True when the subscription sits in the wildcard bucket. An empty
   * resource array is neither: it matches nothing, as before. */
  isWildcard: boolean;
  /** Precomputed type allow-set; null = all types. */
  types: Set<string> | null;
  /** Precomputed allowed tenants; null = no tenant filter. */
  allowedTenants: Set<string> | null;
  active: boolean;
}

/**
 * Creates an in-memory Realtime EventBus supporting channel filtering,
 * resource wildcards, and multi-tenant isolation.
 *
 * Subscriptions are indexed by resource (plus one wildcard bucket), so
 * publishing touches only subscribers that can match the event's
 * resource instead of scanning every subscription. Type and tenant
 * allow-sets are precomputed at subscribe time; the event's tenant ids
 * are resolved once per publish. Delivery order remains subscription
 * order across the matching buckets. Tenant-scoped subscriptions fail
 * closed for missing or bypassed events, exactly as before.
 */
export function createEventBus(): EventBus {
  let counter = 0;
  let total = 0;
  const byResource = new Map<string, Set<Subscription>>();
  const wildcard = new Set<Subscription>();

  const bucketFor = (resource: string): Set<Subscription> => {
    let bucket = byResource.get(resource);
    if (!bucket) {
      bucket = new Set();
      byResource.set(resource, bucket);
    }
    return bucket;
  };

  return tagMemoryStore({
    publish(eventInput) {
      counter++;
      const event: RealtimeEvent = {
        id: eventInput.id || `evt_${Date.now()}_${counter}`,
        timestamp: eventInput.timestamp || Date.now(),
        type: eventInput.type,
        resource: eventInput.resource,
        data: eventInput.data,
        ids: eventInput.ids,
        tenantId: eventInput.tenantId,
        tenantIds: eventInput.tenantIds,
        tenantBypassed: eventInput.tenantBypassed,
        meta: eventInput.meta,
      };

      // Hoisted once per publish, not once per subscriber.
      const eventTenantIds = event.tenantIds ?? (event.tenantId != null ? [event.tenantId] : undefined);

      // Merge the resource bucket and the wildcard bucket in
      // subscription order (each bucket is already seq-ordered).
      const specific = byResource.get(event.resource);
      const a = specific ? [...specific] : [];
      const b = [...wildcard];
      let i = 0;
      let j = 0;
      while (i < a.length || j < b.length) {
        const sub = j >= b.length || (i < a.length && a[i]!.seq < b[j]!.seq) ? a[i++]! : b[j++]!;
        if (!sub.active) continue;
        if (sub.types && !sub.types.has(event.type)) continue;
        if (sub.allowedTenants) {
          if (!eventTenantIds || event.tenantBypassed === true ||
              sub.allowedTenants.size === 0 ||
              !eventTenantIds.some((id) => sub.allowedTenants!.has(id))) {
            continue;
          }
        }
        try {
          sub.subscriber(event);
        } catch (err) {
          console.error("[HonoCube EventBus] Error in subscriber callback:", err);
        }
      }
    },

    subscribe(filterOrChannel, subscriber) {
      counter++;
      let filter: EventBusSubscriptionFilter;

      if (typeof filterOrChannel === "string") {
        if (filterOrChannel.startsWith("resource:")) {
          filter = { resource: filterOrChannel.replace("resource:", "") };
        } else if (filterOrChannel.startsWith("tenant:")) {
          filter = { tenantId: filterOrChannel.replace("tenant:", "") };
        } else if (filterOrChannel === "*") {
          filter = { resource: "*" };
        } else {
          filter = { resource: filterOrChannel };
        }
      } else {
        filter = filterOrChannel;
      }

      const resources = filter.resource === undefined
        ? []
        : Array.isArray(filter.resource) ? filter.resource : [filter.resource];
      const isWildcard = filter.resource === undefined || resources.includes("*");
      const buckets = isWildcard ? [] : [...new Set(resources)];

      const types = !filter.type || filter.type === "*" ||
        (Array.isArray(filter.type) && filter.type.includes("*"))
        ? null
        : new Set(Array.isArray(filter.type) ? filter.type : [filter.type]);

      const tenantScoped = Boolean(
        filter.tenantFilterRequired || filter.tenantId || filter.tenantIds?.length
      );
      const allowedTenants = tenantScoped
        ? new Set(filter.tenantIds ?? (filter.tenantId != null ? [filter.tenantId] : []))
        : null;

      const sub: Subscription = {
        seq: counter, subscriber, buckets, isWildcard, types, allowedTenants, active: true,
      };
      if (isWildcard) {
        wildcard.add(sub);
      } else {
        for (const resource of buckets) bucketFor(resource).add(sub);
      }
      total++;

      return () => {
        if (!sub.active) return;
        sub.active = false;
        total--;
        if (isWildcard) {
          wildcard.delete(sub);
        } else {
          for (const resource of buckets) {
            const bucket = byResource.get(resource);
            if (bucket) {
              bucket.delete(sub);
              if (bucket.size === 0) byResource.delete(resource);
            }
          }
        }
      };
    },

    subscriberCount() {
      return total;
    },
  }, "event-bus");
}
