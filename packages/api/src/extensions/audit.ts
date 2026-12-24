import { Context } from "hono";
import { ApiError } from "../utils/errors.js";
import type { Plugin } from "@honocube/contracts";
import { toJsonSafe } from "@honocube/contracts";
import type {
  AuditAction,
  AuditEntry,
  OutboxRecord,
  OutboxEvent,
} from "../types.js";
import type { DatabaseAdapter } from "../adapters/base.js";
import { registerAfterCommit } from "../data/post-commit.js";

/**
 * Builds the audit/outbox seams for a resource. The kernel computes audit
 * diffs and outbox payloads here; persistence and delivery belong to the
 * registered plugin packages and consumer sinks (RFC 0002 P1).
 */
export function createAuditSeams(globalConfig: any, config: any) {
  const getAuditPlugins = (): Plugin[] => {
    // The same plugin instance may arrive via createApp (globalConfig) and
    // via the defineApi resConfig attach — dedupe by identity.
    const all = new Set<Plugin>([
      ...((globalConfig?.plugins as Plugin[] | undefined) ?? []),
      ...(((config as any).plugins as Plugin[] | undefined) ?? []),
    ]);
    return [...all].filter((f) => typeof f.auditSink === "function");
  };

  const isAuditEnabled = () =>
    Boolean(
      config.audit === true ||
        (typeof config.audit === "object" && config.audit.enabled !== false) ||
        (config.audit === undefined &&
          (getAuditPlugins().length > 0 || Boolean(globalConfig?.audit)))
    );

  const auditConfigObj = typeof config.audit === "object" ? config.audit : undefined;

  const allowedAuditActions = new Set<AuditAction>(
    auditConfigObj?.actions ?? [
      "create",
      "update",
      "delete",
      "batch-update",
      "batch-delete",
      "transition",
      "restore",
    ]
  );

  const shouldAuditAction = (action: AuditAction) => {
    const isExplicitlyDisabled =
      config.audit === false ||
      (typeof config.audit === "object" && config.audit.enabled === false);
    if (isExplicitlyDisabled) return false;

    const enabled = isAuditEnabled();
    return enabled && allowedAuditActions.has(action);
  };

  const auditExcludeFields = new Set<string>([
    ...(globalConfig?.audit?.excludeFields ?? []),
    ...(auditConfigObj?.excludeFields ?? []),
  ]);

  const auditMaskFields = new Set<string>([
    ...(globalConfig?.audit?.maskFields ?? []),
    ...(auditConfigObj?.maskFields ?? []),
  ]);

  const auditMaskString = auditConfigObj?.maskString ?? globalConfig?.audit?.maskString ?? "********";

  const resolveActorId = async (c: Context, appContext: any): Promise<string | number | null> => {
    // 1. The explicit audit hook.
    if (globalConfig?.audit?.getActorId) {
      const res = await globalConfig.audit.getActorId(appContext, c as any);
      return res ?? null;
    }
    // 2. AuthPort (RFC 0002 P3 — auth is a port: Better Auth or any adapter).
    const auth = globalConfig?.auth;
    if (auth?.resolve) {
      const actor = await auth.resolve(c as any);
      if (actor && actor.id !== undefined && actor.id !== null) {
        return actor.id as string | number;
      }
    }
    // 3. Heuristic fallback for apps without an auth port.
    if (appContext && typeof appContext === "object") {
      return (
        appContext.userId ??
        appContext.user?.id ??
        appContext.actorId ??
        appContext.sub ??
        null
      );
    }
    return null;
  };

  const dispatchAudit = async (entry: AuditEntry, c: Context, appContext: any) => {
    const auditPromise = (async () => {
      try {
        // One seam: fan the entry out to registered plugins. Persistence is
        // entirely the plugin's concern (RFC 0002 P1 — kernel owns no schema).
        for (const plugin of getAuditPlugins()) {
          await plugin.auditSink!(entry);
        }
      } catch (err) {
        if (globalConfig?.logger?.error) {
          globalConfig.logger.error("Audit logging failed:", err);
        } else {
          console.error("[HonoCube ERROR] Audit logging failed:", err);
        }
      }
    })();

    const mode = globalConfig?.audit?.mode ?? "async";
    if (mode === "sync") {
      await auditPromise;
    } else {
      let executionCtx: any;
      try {
        executionCtx = (c as any).executionCtx;
      } catch {
        // Hono throws if executionCtx is not present in the runtime
      }
      if (executionCtx && typeof executionCtx.waitUntil === "function") {
        executionCtx.waitUntil(auditPromise);
      } else {
        auditPromise.catch(() => {});
      }
    }
  };

  // Outbox Configuration Resolution — the kernel only emits records through
  // the sink seam; storage and delivery live in @honocube/webhooks (RFC 0002
  // §3.4, RFC 0003 Phase 3.2).
  const getOutboxPlugins = (): Plugin[] => {
    // Same call-time lookup as the audit seam — createApp plugins arrive via
    // globalConfig, defineApi plugins via the resConfig attach.
    const all = new Set<Plugin>([
      ...((globalConfig?.plugins as Plugin[] | undefined) ?? []),
      ...(((config as any).plugins as Plugin[] | undefined) ?? []),
    ]);
    return [...all].filter((f) => typeof f.outboxSink === "function");
  };

  const isOutboxEnabled = Boolean(
    config.outbox === true ||
    (typeof config.outbox === "object" && config.outbox.enabled !== false) ||
    (config.outbox === undefined &&
      (Boolean(globalConfig?.outbox?.sink) || getOutboxPlugins().length > 0) &&
      globalConfig?.outbox?.enabledByDefault !== false)
  );

  const getAllPlugins = (): Plugin[] => [
    ...new Set<Plugin>([
      ...((globalConfig?.plugins as Plugin[] | undefined) ?? []),
      ...(((config as any).plugins as Plugin[] | undefined) ?? []),
    ]),
  ];

  // Write-validation seam (RFC 0003 Phase 3.3): plugins validate payloads
  // before the write; a `{ valid: false }` result rejects with 422.
  const runWriteValidation = async (
    data: any,
    action: string,
    context?: { tenantId?: string | null; appContext?: any }
  ) => {
    const all = getAllPlugins();
    // metadata: true is authoritative in both directions. Assembly
    // already refuses a composed metadata resource without the plugin;
    // this covers a resource mounted standalone (no defineApi), where
    // payload metadata would otherwise be stripped and silently lost.
    if (
      config.metadata === true &&
      !all.some((f) => f.name === "metadata" && typeof f.writeSink === "function")
    ) {
      throw new ApiError(
        500,
        "METADATA_PLUGIN_REQUIRED",
        `Resource '${config.name}' enables metadata: true but no metadata plugin ` +
          "with an explicit value store is installed. Add " +
          "createMetadataPlugin({ definitions, values: { " +
          `${config.name}: <value store> } }) from @honocube/metadata to ` +
          "createApp/defineApi plugins, or remove metadata: true from the resource. " +
          "Nothing was written."
      );
    }
    for (const plugin of all) {
      if (typeof plugin.validateWrite !== "function") continue;
      const res = await plugin.validateWrite(data, {
        resource: config.name,
        action,
        // Tenant the write belongs to (C4), so tenant-scoped validators
        // (metadata values) never apply another tenant's values.
        tenantId: context?.tenantId ?? null,
        metadataEnabled: config.metadata === true,
        appContext: context?.appContext,
      });
      if (res && res.valid === false) {
        throw new ApiError(
          422,
          "WRITE_VALIDATION_FAILED",
          "Write validation failed.",
          res.errors
        );
      }
    }
  };

  /**
   * Write-persistence seam: plugins persist payload-owned data (the
   * metadata plugin's payload `metadata` object through its explicit
   * per-resource value store) inside the mutation transaction, or
   * enlist a statement in the driver batch. A sink that cannot enlist
   * is deferred to after-commit in batch mode — never run during
   * batch assembly, which would persist orphans for a failed batch.
   */
  const persistWritePlugins = async (
    data: any,
    context: {
      action: string;
      source?: string;
      recordId: unknown;
      tenantId?: string | null;
      appContext?: any;
    },
    tx: DatabaseAdapter<any, any, any>,
    c: Context,
    stmts?: any[]
  ) => {
    const plugins = getAllPlugins().filter(
      (f) => typeof f.writeSink === "function"
    );
    if (plugins.length === 0) return;
    const batch = Array.isArray(stmts);
    const enlistment = {
      batch,
      enlist: (stmt: any) => { if (batch) stmts!.push(stmt); },
      defer: (task: () => void | Promise<void>) => registerAfterCommit(tx, task),
    };
    for (const plugin of plugins) {
      const run = () =>
        plugin.writeSink!(
          data,
          {
            resource: config.name,
            action: context.action,
            source: context.source,
            recordId: context.recordId,
            tenantId: context.tenantId ?? null,
            metadataEnabled: config.metadata === true,
            appContext: context.appContext,
          },
          tx as any,
          c as any,
          context.appContext,
          enlistment as any
        );
      if (batch && (plugin as any).writeSinkEnlists !== true) {
        registerAfterCommit(tx, run);
      } else {
        await run();
      }
    }
  };

  const outboxConfigObj = typeof config.outbox === "object" ? config.outbox : undefined;

  const allowedOutboxEvents = new Set<string>(
    outboxConfigObj?.events ?? [
      "create",
      "update",
      "delete",
      "batch-update",
      "batch-delete",
      "transition",
      "restore",
    ]
  );

  const shouldRecordOutboxEvent = (event: string) => isOutboxEnabled && allowedOutboxEvents.has(event);

  const createOutboxEntry = (
    event: OutboxEvent,
    recordId: string | number,
    payload: any,
    tenancyVal?: any
  ): OutboxRecord => {
    const id = typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : Math.random().toString(36).substring(2) + Date.now().toString(36);
    return {
      id,
      resource: config.name,
      // recordId is typed string|number but call sites may hand over a row
      // or column object (batch parent resolution) — coerce to a primitive.
      recordId:
        recordId === null || recordId === undefined
          ? "0"
          : typeof recordId === "object"
            ? String((toJsonSafe(recordId) as any)?.id ?? "0")
            : recordId,
      event,
      // Payloads must be JSON-safe: they are signed, stored and replayed
      // (RFC 0002 §3.4). Drizzle columns/SQL fragments are stripped here.
      payload: toJsonSafe(payload),
      tenantId: tenancyVal !== undefined && tenancyVal !== null ? String(tenancyVal) : null,
      status: "pending",
      attempts: 0,
      createdAt: new Date().toISOString(),
    };
  };

  const strictEnlistment = () =>
    Boolean(globalConfig?.atomicity?.strictOutboxEnlistment ?? config.atomicity?.strictOutboxEnlistment);

  const warnedSinks = new Set<string>();
  const warnNonEnlisting = (name: string) => {
    if (warnedSinks.has(name)) return;
    warnedSinks.add(name);
    const message =
      `[HonoCube] Outbox sink "${name}" does not enlist its insert in the ` +
      `write batch; deferring it to after-commit so a failed batch leaves ` +
      `no orphan outbox row. Declare enlists/outboxSinkEnlists and use the ` +
      `enlistment context for transactional persistence, or set ` +
      `atomicity.strictOutboxEnlistment to refuse instead.`;
    if (globalConfig?.logger?.warn) globalConfig.logger.warn(message);
    else console.warn(message);
  };

  /**
   * Pre-prepare check (P0.2 / H23): under strict enlistment, a batch
   * write whose outbox sink cannot enlist is refused before prepare —
   * no naming numbers or hooks consumed.
   */
  const assertBatchOutboxEnlistment = () => {
    if (!strictEnlistment() || !isOutboxEnabled) return;
    const sink = globalConfig?.outbox?.sink;
    if (sink && sink.enlists !== true) {
      throw new ApiError(
        500, "OUTBOX_ENLISTMENT_REQUIRED",
        "Outbox sink does not enlist in the write batch and atomicity.strictOutboxEnlistment is set. " +
        "Declare sink.enlists = true and enlist the insert statement, or disable strict enlistment."
      );
    }
    for (const plugin of getOutboxPlugins()) {
      if ((plugin as any).outboxSinkEnlists !== true) {
        throw new ApiError(
          500, "OUTBOX_ENLISTMENT_REQUIRED",
          `Outbox plugin "${plugin.name}" does not enlist in the write batch and atomicity.strictOutboxEnlistment is set.`
        );
      }
    }
  };

  const persistOutboxEntry = async (
    outboxEntry: OutboxRecord,
    tx: DatabaseAdapter<any, any, any>,
    c: Context,
    appContext: any,
    stmts?: any[]
  ) => {
    // The one seam (RFC 0002 §3.4): the kernel hands the record to the
    // consumer sink and to plugins. Persistence and delivery are the
    // plugin's concern (@honocube/webhooks).
    //
    // Enlistment (H23): in batch mode `stmts` is the atomic statement
    // list. A sink that enlists puts its insert in that list, so it
    // commits or rolls back with the mutation. A sink that cannot
    // enlist is NOT called during batch assembly (that persisted orphan
    // rows for mutations that never happened); it is deferred to this
    // request's after-commit queue instead. In transaction mode the
    // sink runs inside the real transaction via `tx`.
    const batch = Array.isArray(stmts);
    const enlistment = {
      batch,
      enlist: (stmt: any) => { if (batch) stmts!.push(stmt); },
      defer: (task: () => void | Promise<void>) => registerAfterCommit(tx, task),
    };

    const sink = globalConfig?.outbox?.sink;
    if (sink) {
      if (batch && sink.enlists !== true) {
        warnNonEnlisting("global outbox sink");
        registerAfterCommit(tx, () => sink(outboxEntry, tx, c as any, appContext, enlistment));
      } else {
        await sink(outboxEntry, tx, c as any, appContext, enlistment);
      }
    }
    for (const plugin of getOutboxPlugins()) {
      if (batch && (plugin as any).outboxSinkEnlists !== true) {
        warnNonEnlisting(plugin.name);
        registerAfterCommit(tx, () =>
          plugin.outboxSink!(outboxEntry, tx as any, c as any, appContext, enlistment as any)
        );
      } else {
        await plugin.outboxSink!(outboxEntry, tx as any, c as any, appContext, enlistment as any);
      }
      if (plugin.afterCommit) {
        registerAfterCommit(tx, () => plugin.afterCommit!(outboxEntry, c as any, appContext));
      }
    }
  };

  return {
    getAuditPlugins,
    isAuditEnabled,
    shouldAuditAction,
    auditConfigObj,
    auditExcludeFields,
    auditMaskFields,
    auditMaskString,
    resolveActorId,
    dispatchAudit,
    getOutboxPlugins,
    isOutboxEnabled,
    runWriteValidation,
    persistWritePlugins,
    shouldRecordOutboxEvent,
    createOutboxEntry,
    persistOutboxEntry,
    assertBatchOutboxEnlistment,
  };
}
