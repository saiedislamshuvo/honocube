import { Context } from "hono";
import { ApiError } from "../utils/errors.js";
import type { Feature } from "@honocube/contracts";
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
 * registered feature packages and consumer sinks (RFC 0002 P1).
 */
export function createAuditSeams(globalConfig: any, config: any) {
  const getAuditFeatures = (): Feature[] => {
    // The same feature instance may arrive via createApp (globalConfig) and
    // via the defineApi resConfig attach — dedupe by identity.
    const all = new Set<Feature>([
      ...((globalConfig?.features as Feature[] | undefined) ?? []),
      ...(((config as any).features as Feature[] | undefined) ?? []),
    ]);
    return [...all].filter((f) => typeof f.auditSink === "function");
  };

  const isAuditEnabled = () =>
    Boolean(
      config.audit === true ||
        (typeof config.audit === "object" && config.audit.enabled !== false) ||
        (config.audit === undefined &&
          (getAuditFeatures().length > 0 || Boolean(globalConfig?.audit)))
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
        // One seam: fan the entry out to registered features. Persistence is
        // entirely the feature's concern (RFC 0002 P1 — kernel owns no schema).
        for (const feature of getAuditFeatures()) {
          await feature.auditSink!(entry);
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
  const getOutboxFeatures = (): Feature[] => {
    // Same call-time lookup as the audit seam — createApp features arrive via
    // globalConfig, defineApi features via the resConfig attach.
    const all = new Set<Feature>([
      ...((globalConfig?.features as Feature[] | undefined) ?? []),
      ...(((config as any).features as Feature[] | undefined) ?? []),
    ]);
    return [...all].filter((f) => typeof f.outboxSink === "function");
  };

  const isOutboxEnabled = Boolean(
    config.outbox === true ||
    (typeof config.outbox === "object" && config.outbox.enabled !== false) ||
    (config.outbox === undefined &&
      (Boolean(globalConfig?.outbox?.sink) || getOutboxFeatures().length > 0) &&
      globalConfig?.outbox?.enabledByDefault !== false)
  );

  // Write-validation seam (RFC 0003 Phase 3.3): features validate payloads
  // before the write; a `{ valid: false }` result rejects with 422.
  const runWriteValidation = async (data: any, action: string) => {
    const all = new Set<Feature>([
      ...((globalConfig?.features as Feature[] | undefined) ?? []),
      ...(((config as any).features as Feature[] | undefined) ?? []),
    ]);
    for (const feature of all) {
      if (typeof feature.validateWrite !== "function") continue;
      const res = await feature.validateWrite(data, { resource: config.name, action });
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

  const outboxConfigObj = typeof config.outbox === "object" ? config.outbox : undefined;

  const allowedOutboxEvents = new Set<string>(
    outboxConfigObj?.events ?? [
      "create",
      "update",
      "delete",
      "batch-update",
      "batch-delete",
      "transition",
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

  const persistOutboxEntry = async (
    outboxEntry: OutboxRecord,
    tx: DatabaseAdapter<any, any, any>,
    c: Context,
    appContext: any,
    _stmts?: any[]
  ) => {
    // The one seam (RFC 0002 §3.4): the kernel hands the record to the
    // consumer sink and to features inside the transaction. Persistence and
    // delivery are the feature's concern (@honocube/webhooks).
    if (globalConfig?.outbox?.sink) {
      await globalConfig.outbox.sink(outboxEntry, tx, c as any, appContext);
    }
    for (const feature of getOutboxFeatures()) {
      await feature.outboxSink!(outboxEntry, tx, c as any, appContext);
      if (feature.afterCommit) {
        registerAfterCommit(tx, () => feature.afterCommit!(outboxEntry, c, appContext));
      }
    }
  };

  return {
    getAuditFeatures,
    isAuditEnabled,
    shouldAuditAction,
    auditConfigObj,
    auditExcludeFields,
    auditMaskFields,
    auditMaskString,
    resolveActorId,
    dispatchAudit,
    getOutboxFeatures,
    isOutboxEnabled,
    runWriteValidation,
    shouldRecordOutboxEvent,
    createOutboxEntry,
    persistOutboxEntry,
  };
}
