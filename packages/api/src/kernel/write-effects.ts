import { getClientIp, getUserAgent, isTrustProxy } from "../http/request-info.js";
import { computeFieldDiff, sanitizeAuditSnapshot } from "../plugin/audit-helpers.js";
import { syncVirtualTableRecord, indexableSearchFields } from "../data/search/engine.js";
import { projectSystemRecord, systemDiffSets } from "./project-system.js";

/**
 * Post-write effects for the shared write pipeline (epic #384 phase 3).
 *
 * Every write surface — single, batch, import, sync-downstream —
 * funnels its written units through here so audit, outbox, search, realtime
 * events and cache invalidation cannot be forgotten by one path and present
 * on another. Audit/outbox actions reuse create/update/delete (transition
 * when a workflow transition ran); the originating surface is recorded in
 * `metadata.source` / payload `source` instead of inventing new action
 * values per surface. Batch writes therefore produce one audit/outbox entry
 * per written record, never one aggregate entry for ids that may not have
 * been written.
 */
export function createWriteEffects(deps: any) {
  const {
    config, globalConfig, shouldRecordOutboxEvent, createOutboxEntry, persistOutboxEntry,
    persistWritePlugins,
    shouldAuditAction, resolveActorId, dispatchAudit, auditConfigObj,
    auditExcludeFields, auditMaskFields, auditMaskString,
    emitEvent, invalidateCache,
  } = deps;

  /** Audit/outbox action for a written unit. */
  const actionFor = (unit: any): string =>
    unit.workflow?.isTransition ? "transition" : unit.kind;

  /**
   * Whether an audit entry should be emitted. Legacy batch action names in
   * `audit.actions` still count for batch-sourced units so existing config
   * keeps working after entries became per-record.
   */
  const shouldAuditUnit = (unit: any): boolean => {
    const action = actionFor(unit);
    if (shouldAuditAction(action)) return true;
    if (action === "transition" && shouldAuditAction("update")) return true;
    if (unit.source === "batch" && shouldAuditAction(`batch-${unit.kind}`)) return true;
    return false;
  };

  const shouldOutboxUnit = (unit: any): boolean => {
    const action = actionFor(unit);
    if (shouldRecordOutboxEvent(action)) return true;
    if (action === "transition" && shouldRecordOutboxEvent("update")) return true;
    if (unit.source === "batch" && shouldRecordOutboxEvent(`batch-${unit.kind}`)) return true;
    return false;
  };

  // System projection (H2): outbox/audit payloads never carry hidden or
  // FLAC-restricted values; audit exclude/mask config unions in additively.
  const diffSets = () => systemDiffSets(config, auditExcludeFields, auditMaskFields);
  const projectForSystem = (record: any) =>
    record == null ? record : projectSystemRecord(config, record);

  const tenantValueFor = (ctx: any, unit: any) =>
    unit.tenantOverride !== undefined
      ? unit.tenantOverride
      : ctx.tenancy?.isTenancyActive && !ctx.tenancy?.isBypassed
        ? ctx.tenancy.tenantVal
        : null;

  /**
   * Builds and persists the outbox entry for one unit. Called inside the
   * write transaction (imperative) or with the batch statement list so a
   * sink can enlist its own statement in the same atomic batch.
   */
  const persistUnitOutbox = async (ctx: any, unit: any, record: any, tx: any, stmts?: any[]) => {
    if (!shouldOutboxUnit(unit)) return undefined;
    const action = actionFor(unit);
    const recordId = record?.id ?? unit.id ?? unit.data?.id ?? "0";
    const tenantVal = tenantValueFor(ctx, unit);
    let payload: Record<string, any>;
    if (unit.kind === "create") {
      payload = { id: recordId, data: projectForSystem(record ?? unit.data), tenantId: tenantVal, source: unit.source };
    } else if (unit.kind === "delete") {
      payload = { id: recordId, previous: projectForSystem(unit.existing), tenantId: tenantVal, source: unit.source };
    } else {
      const { exclude, mask } = diffSets();
      payload = {
        id: recordId,
        data: projectForSystem(record ?? unit.data),
        previous: projectForSystem(unit.existing),
        diff: computeFieldDiff(unit.existing, record ?? unit.data, exclude, mask, auditMaskString),
        tenantId: tenantVal,
        source: unit.source,
      };
      if (unit.workflow?.isTransition) {
        payload.workflow = {
          from: unit.workflow.currentState,
          to: unit.workflow.targetState,
          action: unit.workflow.action ?? unit.workflow.matchingTransition?.action,
          ...(unit.workflow.reason ? { reason: unit.workflow.reason } : {}),
        };
      }
    }
    const entry = createOutboxEntry(action, recordId, payload, tenantVal);
    await persistOutboxEntry(entry, tx, ctx.c, ctx.appContext, stmts);
    return entry;
  };

  /**
   * Payload-owned plugin persistence for one unit (payload `metadata`
   * through the metadata plugin's explicit store). Called inside the
   * write transaction, or with the batch statement list so the sink
   * can enlist in the same atomic batch. Only create/update units
   * carry a payload; `recordId` is the written record's id (a SQL
   * parent-id expression in batch mode when the caller supplies one).
   */
  const persistUnitWrite = async (
    ctx: any,
    unit: any,
    record: any,
    tx: any,
    stmts?: any[],
    recordIdOverride?: unknown
  ) => {
    if (unit.kind !== "create" && unit.kind !== "update") return;
    if (!persistWritePlugins) return;
    const tenantVal =
      unit.metadataTenantId !== undefined
        ? unit.metadataTenantId
        : tenantValueFor(ctx, unit);
    await persistWritePlugins(
      unit.rawData ?? {},
      {
        action: unit.kind,
        source: unit.source,
        recordId: recordIdOverride ?? record?.id ?? unit.id ?? unit.data?.id,
        tenantId:
          tenantVal === undefined || tenantVal === null || tenantVal === ""
            ? null
            : String(tenantVal),
        appContext: ctx.appContext,
      },
      tx,
      ctx.c,
      stmts
    );
  };

  /** Search virtual-table sync for one written unit (after commit). */
  const syncUnitSearch = async (ctx: any, unit: any, record: any) => {
    if (config.search?.virtualTable?.sync !== "hooks") return;
    const searchRecord = unit.kind === "delete" ? { id: unit.id } : record;
    if (!searchRecord) return;
    try {
      await syncVirtualTableRecord(
        // A restored record re-enters search like an update.
        unit.kind === "restore" ? "update" : unit.kind,
        searchRecord,
        config.search.virtualTable,
        // H16: hidden / FLAC-restricted fields are never indexed.
        indexableSearchFields(config),
        ctx.adapter
      );
    } catch (err) {
      // The write has committed; a search-sync failure must not fail the
      // request or suppress audit/event effects. Surface it in logs.
      if (globalConfig?.logger?.error) globalConfig.logger.error("Search sync failed:", err);
      else console.error("[HonoCube ERROR] Search sync failed:", err);
    }
  };

  /** Audit entries for every written unit, dispatched after commit. */
  const dispatchUnitAudits = async (ctx: any, written: Array<{ unit: any; record: any }>) => {
    const auditable = written.filter(({ unit }) => !unit.noop && shouldAuditUnit(unit));
    if (auditable.length === 0) return;
    const actorId = await resolveActorId(ctx.c, ctx.appContext);
    for (const { unit, record } of auditable) {
      const action = actionFor(unit);
      const recordId = unit.id ?? record?.id;
      let customMeta: Record<string, unknown> | undefined;
      if (auditConfigObj?.metadata) {
        customMeta = await auditConfigObj.metadata(ctx.c, ctx.appContext, (record ?? unit.existing) as any);
      }
      const metadata: Record<string, unknown> = { ...customMeta, source: unit.source };
      if (unit.workflow?.isTransition) {
        metadata.workflow = {
          from: unit.workflow.currentState,
          to: unit.workflow.targetState,
          action: unit.workflow.action ?? unit.workflow.matchingTransition?.action,
          ...(unit.workflow.reason ? { reason: unit.workflow.reason } : {}),
        };
      }
      await dispatchAudit({
        resource: config.name,
        recordId,
        action,
        actorId,
        source: "kernel",
        tenantId: tenantValueFor(ctx, unit) != null ? String(tenantValueFor(ctx, unit)) : null,
        diff: unit.kind === "delete"
          ? []
          : computeFieldDiff(unit.existing ?? null, record ?? unit.data, diffSets().exclude, diffSets().mask, auditMaskString),
        oldData: auditConfigObj?.includeSnapshots && unit.existing
          ? sanitizeAuditSnapshot(projectForSystem(unit.existing), auditExcludeFields, auditMaskFields, auditMaskString)
          : null,
        newData: auditConfigObj?.includeSnapshots && record && unit.kind !== "delete"
          ? sanitizeAuditSnapshot(projectForSystem(record), auditExcludeFields, auditMaskFields, auditMaskString)
          : null,
        metadata,
        ip: getClientIp(ctx.c, { trustProxy: isTrustProxy(globalConfig) }),
        userAgent: getUserAgent(ctx.c),
        timestamp: new Date().toISOString(),
      }, ctx.c, ctx.appContext);
    }
  };

  /**
   * Everything that happens once the write transaction has committed:
   * search sync, the single realtime event + cache invalidation for the
   * call, then per-unit audit entries.
   */
  const runPostCommitEffects = async (
    ctx: any,
    written: Array<{ unit: any; record: any }>,
    options: any = {}
  ) => {
    // Empty-data updates (noop) emit no effects at all (H22).
    written = written.filter(({ unit }) => !unit.noop);
    for (const { unit, record } of written) {
      await syncUnitSearch(ctx, unit, record);
    }
    if (options.event !== false && written.length > 0) {
      const event = (typeof options.event === "function" ? options.event(written) : options.event) ?? {};
      const first = written[0]!;
      const type = event.type ?? (written.length === 1 ? actionFor(first.unit) : first.unit.kind);
      const data = "data" in event ? event.data : written.length === 1 ? first.record : undefined;
      const ids = event.ids ?? (written.length === 1 && first.unit.kind !== "delete"
        ? undefined
        : written.map(({ unit, record }) => record?.id ?? unit.id));
      await emitEvent(ctx.appContext, type, data, ids, ctx.tenancy, ctx.c);
    }
    if (options.invalidateCache !== false && written.length > 0) {
      await invalidateCache();
    }
    await dispatchUnitAudits(ctx, written);
  };

  return {
    actionFor,
    shouldAuditUnit,
    shouldOutboxUnit,
    persistUnitOutbox,
    persistUnitWrite,
    syncUnitSearch,
    dispatchUnitAudits,
    runPostCommitEffects,
  };
}
