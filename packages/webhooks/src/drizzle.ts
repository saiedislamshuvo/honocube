/**
 * Drizzle-backed stores (optional — import from `@honocube/webhooks/drizzle`).
 *
 * Bring your own tables: copy the per-dialect gists from the
 * feature-tables guide into your schema/migration (or declare them
 * with the shipped `./schema/*` factories), then pass `{ db, table }`
 * per store. Existing tables with different JS property names work
 * via the `columns` mapping; differing storage shapes via
 * `transforms`. Honocube never creates the tables.
 *
 * Values are shaped by the actual declared column: JSON fields are
 * native values in `jsonb`/`json` columns and JSON text in text
 * columns; timestamps are ISO text except date-mode columns (MySQL
 * `timestamp`), which take a `Date`; `enabled` is a boolean except
 * plain-integer columns, which take 1/0. Reads tolerate legacy rows
 * (JSON stored as a string in a native JSON column, `Date`
 * timestamps, 0/1 booleans) and always return canonical records:
 * parsed JSON, ISO timestamps, real booleans.
 */

import { eq, and, asc, desc, inArray, lte, isNull, isNotNull, or, gte, lt } from "drizzle-orm";
import type {
  OutboxRecord,
  WebhookDeliveryRecord,
  WebhookEndpoint,
  WebhookDeliveryFilter,
  PluginTenantScope,
  TableAdapterOptions,
  ColumnMapper,
} from "@honocube/contracts";
import {
  tenantScopeMatches,
  tenantScopeCondition,
  normalizeTenantScope,
  assertTenantCreateAllowed,
  assertTenantImmutable,
  createColumnMapper,
  shapeJsonForColumn,
  parseJsonColumn,
  shapeTimestampForColumn,
  parseTimestampColumn,
  shapeBooleanForColumn,
  parseBooleanColumn,
} from "@honocube/contracts";
import type { OutboxStore, DeliveryStore, WebhookEndpointStore } from "./store.js";

/** Canonical outbox fields the adapter maps onto your table. */
export type OutboxField =
  | "id" | "resource" | "recordId" | "event" | "payload" | "headers"
  | "tenantId" | "status" | "attempts" | "lastError" | "nextRetryAt"
  | "createdAt" | "updatedAt";

export const OUTBOX_FIELDS: readonly OutboxField[] = [
  "id", "resource", "recordId", "event", "payload", "headers",
  "tenantId", "status", "attempts", "lastError", "nextRetryAt",
  "createdAt", "updatedAt",
];

/** Canonical delivery-log fields the adapter maps onto your table. */
export type WebhookDeliveryField =
  | "id" | "outboxId" | "endpointUrl" | "event" | "attempt" | "statusCode"
  | "durationMs" | "error" | "requestHeaders" | "requestPayload"
  | "responseBody" | "tenantId" | "timestamp";

export const WEBHOOK_DELIVERY_FIELDS: readonly WebhookDeliveryField[] = [
  "id", "outboxId", "endpointUrl", "event", "attempt", "statusCode",
  "durationMs", "error", "requestHeaders", "requestPayload",
  "responseBody", "tenantId", "timestamp",
];

/** Canonical endpoint-registry fields the adapter maps onto your table. */
export type WebhookEndpointField =
  | "id" | "name" | "description" | "url" | "secret" | "events" | "headers"
  | "enabled" | "tenantId" | "createdAt" | "updatedAt";

export const WEBHOOK_ENDPOINT_FIELDS: readonly WebhookEndpointField[] = [
  "id", "name", "description", "url", "secret", "events", "headers",
  "enabled", "tenantId", "createdAt", "updatedAt",
];

export type DrizzleOutboxStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, OutboxField>;
export type DrizzleDeliveryStoreOptions<TDb = any, TTable = any> =
  TableAdapterOptions<TDb, TTable, WebhookDeliveryField>;
export interface DrizzleWebhookEndpointStoreOptions<TDb = any, TTable = any>
  extends TableAdapterOptions<TDb, TTable, WebhookEndpointField> {
  /** Endpoints seeded (registered) at construction; awaited on first use. */
  initialEndpoints?: WebhookEndpoint[];
}

/** SQL tenant predicate for a mapped column (C4); undefined = system scope. */
const tenantCond = <F extends string>(
  scope: PluginTenantScope,
  mapper: ColumnMapper<F>,
  field: F
) =>
  mapper.has(field)
    ? tenantScopeCondition(scope, mapper.column(field) as any, { eq, or, isNull })
    : undefined;

const andAll = (conds: any[]) => {
  const present = conds.filter(Boolean);
  return present.length === 0 ? undefined : present.length === 1 ? present[0] : and(...present);
};

export function createDrizzleOutboxStore<TDb = any, TTable = any>(
  options: DrizzleOutboxStoreOptions<TDb, TTable>
): OutboxStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<OutboxField>({
    table,
    fields: OUTBOX_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "webhook outbox store",
  });
  const col = (field: OutboxField) => mapper.column(field) as any;

  const toValues = (e: OutboxRecord) =>
    mapper.toDbValues({
      id: e.id,
      resource: e.resource,
      recordId: String(e.recordId),
      event: e.event,
      payload: shapeJsonForColumn(col("payload"), e.payload ?? null),
      headers: shapeJsonForColumn(col("headers"), e.headers ?? null),
      tenantId: e.tenantId == null ? null : String(e.tenantId),
      status: e.status,
      attempts: e.attempts,
      lastError: e.lastError ?? null,
      nextRetryAt: shapeTimestampForColumn(col("nextRetryAt"), e.nextRetryAt ?? null),
      createdAt: shapeTimestampForColumn(col("createdAt"), e.createdAt),
      updatedAt: shapeTimestampForColumn(col("updatedAt"), e.updatedAt ?? null),
    });

  const fromRow = (row: any): OutboxRecord => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      resource: r.resource as string,
      recordId: r.recordId as string,
      event: r.event as string,
      payload: parseJsonColumn(r.payload),
      headers: parseJsonColumn(r.headers),
      tenantId: (r.tenantId as string | null) ?? null,
      status: r.status as OutboxRecord["status"],
      attempts: r.attempts as number,
      lastError: (r.lastError as string | null) ?? null,
      nextRetryAt: parseTimestampColumn(r.nextRetryAt) ?? null,
      createdAt: parseTimestampColumn(r.createdAt) as string,
      updatedAt: parseTimestampColumn(r.updatedAt) ?? null,
    };
  };

  // Runs one conditional UPDATE and reports whether a row matched.
  // `returning` where the driver supports it; otherwise the
  // affected-rows shape is read defensively per driver (MySQL is
  // SQL-generation/simulated in tests — no live proof).
  const conditionalUpdate = async (
    patch: Record<string, unknown>,
    where: any
  ): Promise<boolean> => {
    const values: Record<string, unknown> = { ...patch };
    if ("nextRetryAt" in values) {
      values.nextRetryAt = shapeTimestampForColumn(
        col("nextRetryAt"),
        (values.nextRetryAt as string | null) ?? null
      );
    }
    values.updatedAt = shapeTimestampForColumn(
      col("updatedAt"),
      new Date().toISOString()
    );
    const query = db.update(table).set(mapper.toDbValues(values)).where(where);
    const result =
      typeof query.returning === "function"
        ? await query.returning({ id: col("id") })
        : await query;
    if (Array.isArray(result)) {
      const head = result[0] as any;
      if (head && typeof head === "object" && "affectedRows" in head) {
        return Number(head.affectedRows) > 0;
      }
      return result.length > 0;
    }
    const affected =
      (result as any)?.affectedRows ?? (result as any)?.rowsAffected;
    return typeof affected === "number" ? affected > 0 : false;
  };

  return {
    inTransaction(tx) {
      return createDrizzleOutboxStore({ ...options, db: tx.getDb() });
    },
    enlistStatement(entry, tx) {
      // Statement built from the mutation's own db instance so the
      // driver batch executes it atomically with the write.
      const batchDb = typeof tx?.getDb === "function" ? tx.getDb() : db;
      return batchDb.insert(table).values(toValues(entry));
    },
    async record(entry) {
      await db.insert(table).values(toValues(entry));
      return entry;
    },
    async listDue(limit = 50) {
      const now = shapeTimestampForColumn(col("nextRetryAt"), new Date().toISOString());
      const rows = await db
        .select()
        .from(table)
        .where(and(eq(col("status"), "pending"), or(isNull(col("nextRetryAt")), lte(col("nextRetryAt"), now))))
        .orderBy(desc(col("createdAt")))
        .limit(limit);
      return rows.map(fromRow);
    },
    async updateStatus(id, patch) {
      await db
        .update(table)
        .set(
          mapper.toDbValues({
            status: patch.status,
            attempts: patch.attempts ?? 0,
            lastError: patch.lastError ?? null,
            nextRetryAt: shapeTimestampForColumn(col("nextRetryAt"), patch.nextRetryAt ?? null),
            updatedAt: shapeTimestampForColumn(col("updatedAt"), new Date().toISOString()),
          })
        )
        .where(eq(col("id"), id));
    },
    async get(id) {
      const rows = await db.select().from(table).where(eq(col("id"), id)).limit(1);
      return rows.length > 0 ? fromRow(rows[0]) : undefined;
    },
    async claim(id, attempt) {
      // One conditional UPDATE is the atomic gate: terminal records
      // and duplicate deliveries of an already-claimed attempt match
      // no row. (MySQL is SQL-generation/simulated in tests; the
      // affected-rows shape is read defensively per driver.)
      return conditionalUpdate(
        { status: "processing", attempts: attempt },
        and(
          eq(col("id"), id),
          inArray(col("status"), ["pending", "processing"]),
          lt(col("attempts"), attempt)
        )
      );
    },
    async claimPending(id) {
      // Pre-enqueue gate: only a still-pending record moves to
      // processing; attempts are untouched. A record the poll
      // already delivered/failed/claimed matches no row.
      return conditionalUpdate(
        { status: "processing", lastError: null, nextRetryAt: null },
        and(eq(col("id"), id), eq(col("status"), "pending"))
      );
    },
    async resetClaim(id, expectedAttempts) {
      // Recovery gate: only the exact stuck state the caller read
      // (processing, same attempt count) resets. A newer queue
      // claim, a terminal transition, or another recovery's reset
      // matches no row.
      return conditionalUpdate(
        { status: "processing", attempts: 0, nextRetryAt: null },
        and(
          eq(col("id"), id),
          eq(col("status"), "processing"),
          eq(col("attempts"), expectedAttempts)
        )
      );
    },
    async listByStatus(status, limit = 50) {
      const rows = await db
        .select()
        .from(table)
        .where(eq(col("status"), status))
        .orderBy(asc(col("createdAt")))
        .limit(limit);
      return rows.map(fromRow);
    },
    async clear(scope) {
      const cond = tenantCond(scope, mapper, "tenantId");
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
      // No tenant column + tenant scope: fail closed, delete nothing.
    },
  };
}

export function createDrizzleDeliveryStore<TDb = any, TTable = any>(
  options: DrizzleDeliveryStoreOptions<TDb, TTable>
): DeliveryStore {
  const { db, table } = options as { db: any; table: any };
  // `tenantId` is optional for legacy tables predating the column
  // (existing tables: `ALTER TABLE webhook_deliveries ADD COLUMN
  // tenant_id TEXT`); mapping it explicitly makes it required. A
  // table without it fails closed on tenant scopes.
  const mapper = createColumnMapper<WebhookDeliveryField>({
    table,
    fields: WEBHOOK_DELIVERY_FIELDS,
    optionalFields: ["tenantId"],
    columns: options.columns,
    transforms: options.transforms,
    owner: "webhook delivery store",
  });
  const col = (field: WebhookDeliveryField) => mapper.column(field) as any;

  const toValues = (d: WebhookDeliveryRecord) =>
    mapper.toDbValues({
      id: d.id,
      tenantId: d.tenantId ?? null,
      outboxId: d.outboxId ?? null,
      endpointUrl: d.endpointUrl,
      event: d.event,
      attempt: d.attempt,
      statusCode: d.statusCode ?? null,
      durationMs: d.durationMs,
      error: d.error ?? null,
      requestHeaders: shapeJsonForColumn(col("requestHeaders"), d.requestHeaders ?? null),
      requestPayload: shapeJsonForColumn(col("requestPayload"), d.requestPayload ?? null),
      responseBody: d.responseBody ?? null,
      timestamp: shapeTimestampForColumn(col("timestamp"), d.timestamp),
    });

  const fromRow = (row: any): WebhookDeliveryRecord => {
    const r = mapper.fromDbRow(row);
    return {
      id: r.id as string,
      tenantId: (r.tenantId as string | null) ?? null,
      outboxId: (r.outboxId as string | null) ?? undefined,
      endpointUrl: r.endpointUrl as string,
      event: r.event as string,
      attempt: r.attempt as number,
      statusCode: (r.statusCode as number | null) ?? null,
      durationMs: r.durationMs as number,
      error: (r.error as string | null) ?? null,
      requestHeaders: parseJsonColumn(r.requestHeaders),
      requestPayload: parseJsonColumn(r.requestPayload),
      responseBody: (r.responseBody as string | null) ?? null,
      timestamp: parseTimestampColumn(r.timestamp) as string,
    };
  };

  return {
    async record(delivery) {
      await db.insert(table).values(toValues(delivery));
    },
    async get(id, scope) {
      const cond = andAll([eq(col("id"), id), tenantCond(scope, mapper, "tenantId")]);
      const rows = await db.select().from(table).where(cond).limit(1);
      const delivery = rows.length > 0 ? fromRow(rows[0]) : undefined;
      // JS backstop for tables without a tenant column: fail closed.
      return delivery && tenantScopeMatches(scope, delivery.tenantId) ? delivery : undefined;
    },
    async list(filter: WebhookDeliveryFilter) {
      const scope = normalizeTenantScope(filter?.tenant ?? filter?.tenantId);
      if (!scope) return []; // No scope = no deliveries, never all tenants (C4).
      const conds: any[] = [tenantCond(scope, mapper, "tenantId")];
      if (filter?.endpointUrl) conds.push(eq(col("endpointUrl"), filter.endpointUrl));
      if (filter?.event) conds.push(eq(col("event"), filter.event));
      // Status predicate in SQL, BEFORE limit (perf B): filtering after
      // LIMIT returned short/empty pages whenever the newest rows were
      // mostly the other status. Success = no error and 2xx; failure is
      // its exact negation (NULL status_code counts as failure).
      if (filter?.status === "success") {
        conds.push(isNull(col("error")), gte(col("statusCode"), 200), lt(col("statusCode"), 300));
      } else if (filter?.status === "failure") {
        conds.push(or(
          isNotNull(col("error")),
          isNull(col("statusCode")),
          lt(col("statusCode"), 200),
          gte(col("statusCode"), 300)
        ));
      }
      let query = db.select().from(table).$dynamic();
      const where = andAll(conds);
      if (where) query = query.where(where);
      query = query.orderBy(desc(col("timestamp")));
      if (filter?.limit && filter.limit > 0) query = query.limit(filter.limit);
      const rows = await query;
      // JS tenant backstop only; status was decided in SQL.
      return rows.map(fromRow).filter((d: WebhookDeliveryRecord) =>
        tenantScopeMatches(scope, d.tenantId)
      );
    },
    async clear(scope) {
      const cond = tenantCond(scope, mapper, "tenantId");
      if (cond) await db.delete(table).where(cond);
      else if (scope.mode === "system") await db.delete(table);
      // No tenant column + tenant scope: fail closed, delete nothing.
    },
  };
}

export function createDrizzleWebhookEndpointStore<TDb = any, TTable = any>(
  options: DrizzleWebhookEndpointStoreOptions<TDb, TTable>
): WebhookEndpointStore {
  const { db, table } = options as { db: any; table: any };
  const mapper = createColumnMapper<WebhookEndpointField>({
    table,
    fields: WEBHOOK_ENDPOINT_FIELDS,
    columns: options.columns,
    transforms: options.transforms,
    owner: "webhook endpoint store",
  });
  const col = (field: WebhookEndpointField) => mapper.column(field) as any;

  const toValues = (e: WebhookEndpoint) =>
    mapper.toDbValues({
      id: e.id,
      name: e.name ?? null,
      description: e.description ?? null,
      url: e.url,
      secret: e.secret,
      events: shapeJsonForColumn(col("events"), e.events ?? null),
      headers: shapeJsonForColumn(col("headers"), e.headers ?? null),
      enabled: shapeBooleanForColumn(col("enabled"), e.enabled),
      tenantId: e.tenantId ?? null,
      createdAt: shapeTimestampForColumn(col("createdAt"), e.createdAt ?? null),
      updatedAt: shapeTimestampForColumn(col("updatedAt"), e.updatedAt ?? null),
    });

  const fromRow = (row: any): WebhookEndpoint => {
    const r = mapper.fromDbRow(row);
    const enabled = parseBooleanColumn(r.enabled) !== false;
    return {
      id: r.id as string,
      name: (r.name as string | null) ?? undefined,
      description: (r.description as string | null) ?? undefined,
      url: r.url as string,
      secret: r.secret as string,
      events: parseJsonColumn(r.events) ?? ["*"],
      headers: parseJsonColumn(r.headers),
      enabled,
      disabled: !enabled,
      tenantId: (r.tenantId as string | null) ?? undefined,
      createdAt: parseTimestampColumn(r.createdAt),
      updatedAt: parseTimestampColumn(r.updatedAt),
    };
  };

  const getRaw = async (id: string) => {
    const rows = await db.select().from(table).where(eq(col("id"), id)).limit(1);
    return rows.length > 0 ? fromRow(rows[0]) : undefined;
  };

  const store: WebhookEndpointStore = {
    async list(scope) {
      await seeded;
      const cond = tenantCond(scope, mapper, "tenantId");
      let query = db.select().from(table);
      if (cond) query = query.where(cond);
      const rows = await query;
      return rows.map(fromRow).filter((ep: WebhookEndpoint) =>
        tenantScopeMatches(scope, ep.tenantId)
      );
    },
    async get(id, scope) {
      await seeded;
      const cond = andAll([eq(col("id"), id), tenantCond(scope, mapper, "tenantId")]);
      const rows = await db.select().from(table).where(cond).limit(1);
      const endpoint = rows.length > 0 ? fromRow(rows[0]) : undefined;
      return endpoint && tenantScopeMatches(scope, endpoint.tenantId) ? endpoint : undefined;
    },
    async register(endpoint, scope) {
      const item: WebhookEndpoint = {
        ...endpoint,
        id: endpoint.id || `wh_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        events: endpoint.events?.length ? endpoint.events : ["*"],
        enabled: endpoint.enabled !== false,
        createdAt: endpoint.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const existing = await getRaw(item.id);
      // Cross-tenant id reuse is a 409, never a PK error or overwrite (C4).
      assertTenantCreateAllowed(existing?.tenantId, Boolean(existing), item.tenantId, scope);
      if (existing) {
        item.createdAt = existing.createdAt ?? item.createdAt;
        await db.update(table).set(toValues(item)).where(eq(col("id"), item.id));
      } else {
        await db.insert(table).values(toValues(item));
      }
      return item;
    },
    async update(id, updates, scope) {
      await seeded;
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return undefined;
      assertTenantImmutable(existing.tenantId, updates.tenantId);
      const updated: WebhookEndpoint = {
        ...existing,
        ...updates,
        id,
        tenantId: existing.tenantId,
        updatedAt: new Date().toISOString(),
      };
      const cond = andAll([eq(col("id"), id), tenantCond(scope, mapper, "tenantId")]);
      await db.update(table).set(toValues(updated)).where(cond);
      return updated;
    },
    async delete(id, scope) {
      await seeded;
      const existing = await getRaw(id);
      if (!existing || !tenantScopeMatches(scope, existing.tenantId)) return false;
      const cond = andAll([eq(col("id"), id), tenantCond(scope, mapper, "tenantId")]);
      await db.delete(table).where(cond);
      return true;
    },
  };

  // initialEndpoints seed through register() (same tenant guards);
  // every read/write awaits seeding so first use sees them. A seeding
  // failure surfaces on first use instead of an unhandled rejection.
  const seeded: Promise<void> = Promise.all(
    (options.initialEndpoints ?? []).map((ep) => store.register(ep))
  ).then(() => undefined);
  seeded.catch(() => {});

  return store;
}
