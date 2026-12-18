import { ApiError } from "../utils/errors.js";
import { projectSystemRecord } from "./project-system.js";
import { applyWriteTenant } from "../policy/write-tenancy.js";
import { resolveValidators, validateWith } from "../core/validation.js";
import { evaluateWorkflowUpdate } from "../policy/workflow-update.js";
import { resolveWorkflowState, stripDisallowedFields } from "../policy/workflow.js";
import { syncRelations } from "./relations.js";
import { createWriteEffects } from "./write-effects.js";
import {
  requireExpectedVersion,
  nextVersionValue,
  occFailedError,
} from "../utils/occ.js";

/**
 * The shared write pipeline (epic #384 phase 3).
 *
 * Before this module every write surface — create, update, delete,
 * batch-update, batch-delete, import rows and sync-downstream —
 * hand-rolled its own authorize → FLAC → workflow → hook → validator →
 * write → effects sequence, and each omitted or reordered something
 * different: batch/import could set workflow status directly, import had
 * no per-record authorize/audit/outbox, and no path re-sanitized after
 * the validator/hooks, so a transform or hook return could reintroduce a
 * FLAC-denied field, a foreign tenant or a non-initial workflow status.
 *
 * Handlers are now thin adapters: routing, rate limiting, resource-level
 * access, body parsing, loading existing rows and response shaping stay
 * with them. The pipeline owns the per-unit policy sequence, the write
 * statements, the transaction and the effects (see write-effects.ts).
 *
 * A WriteUnit is one record mutation:
 *   { kind: "create"|"update"|"delete"|"restore", source, id?, existing?, data?,
 *     predicate?, authorizeAction?, tenantOverride?, beforeHook?,
 *     afterHook?, ... }
 * `source` is "single" | "batch" | "import" | "sync" and is
 * recorded in audit metadata / outbox payloads. Only the transition
 * surfaces (`POST /:id/transition`, `POST /batch-transition`, via
 * `allowWorkflowTransition` + `transitionAction`) may drive a workflow
 * transition; every other surface — PATCH included — rejects direct
 * status changes.
 *
 * Atomicity: "atomic" (single/batch/sync) is all-or-nothing —
 * any missing, out-of-scope, unauthorized or locked unit fails the whole
 * call before anything is written. "partial" (import) executes each unit
 * in its own transaction and collects per-unit errors. `dryRun` runs the
 * full prepare sequence (authorize, FLAC, workflow, validator) with no
 * writes, no naming-series consumption and no effects.
 */
export function createWritePipeline(deps: any) {
  const {
    config, globalConfig, checkAccess, checkWorkflowParentLock,
    enforceWorkflowMutation, sanitizeWritePayload, evaluateFieldRule, runWriteValidation,
    generateSeriesNumber, getTimestampFields, resolveStrategy,
    runTransaction, versionControl,
  } = deps;
  const effects = createWriteEffects(deps);

  const workflowField = () => config.workflow?.field ?? "status";
  const workflowInitial = () => config.workflow?.initial ?? "draft";
  const relationNames = (): string[] => [
    ...((config.relations?.many ?? []).map((r: any) => r.name)),
    ...((config.relations?.pivots ?? []).map((r: any) => r.name)),
  ];

  /** Tenancy as this unit sees it (sync-downstream overrides the tenant). */
  const unitTenancy = (ctx: any, unit: any) =>
    unit.tenantOverride !== undefined
      ? { isTenancyActive: true, isBypassed: false, tenantVal: unit.tenantOverride, tenantField: ctx.tenancy.tenantField }
      : ctx.tenancy;

  /**
   * Tenant immutability for updates: a payload may repeat the row's tenant
   * but never move the row. The field is removed from the write payload —
   * tenancy is server-derived, never client-written.
   */
  const assertTenantImmutable = (ctx: any, unit: any, data: any) => {
    const tenancy = unitTenancy(ctx, unit);
    if (!tenancy.isTenancyActive || tenancy.isBypassed) return;
    const field = tenancy.tenantField;
    if (!(field in data) || data[field] === undefined) return;
    const expected = unit.tenantOverride !== undefined
      ? unit.tenantOverride
      : unit.existing?.[field];
    const attempted = data[field];
    const allowed = Array.isArray(tenancy.tenantVal) ? tenancy.tenantVal : [tenancy.tenantVal];
    if (expected !== undefined && String(attempted) !== String(expected) && !allowed.map(String).includes(String(attempted))) {
      throw new ApiError(403, "TENANT_IMMUTABLE", "Cannot change tenant identifier.");
    }
    if (expected !== undefined && String(attempted) !== String(expected)) {
      throw new ApiError(403, "TENANT_IMMUTABLE", "Cannot change tenant identifier.");
    }
    delete data[field];
  };

  /**
   * Post-hook/validator re-sanitization. Whatever a before-hook return or
   * a validator transform/default produced is put back through FLAC,
   * tenant, workflow-lock and status policy, so trusted code paths cannot
   * accidentally (or a payload transform deliberately) reintroduce a
   * denied field. Fields the workflow transition itself contributed
   * (transition.fields / beforeTransition) are exempt from FLAC only.
   */
  const resanitize = async (ctx: any, unit: any, data: any) => {
    const trusted = unit.trustedFields ?? {};
    const trustedValues: Record<string, any> = {};
    for (const key of Object.keys(trusted)) {
      if (key in data) trustedValues[key] = data[key];
    }
    const out = { ...data };
    if (config.fields) {
      for (const [fieldName, rule] of Object.entries(config.fields as Record<string, any>)) {
        if (rule.write !== undefined && fieldName in out && !(fieldName in trustedValues)) {
          const allowed = await evaluateFieldRule(rule.write, ctx.appContext, unit.existing);
          if (!allowed) delete out[fieldName];
        }
      }
    }
    Object.assign(out, trustedValues);

    // System fields are never payload-written on update/delete units.
    if (unit.kind !== "create") {
      if ("id" in out && String(out.id) !== String(unit.id)) delete out.id;
      if (config.softDelete && config.softDelete in out) delete out[config.softDelete];
    }

    if (unit.kind === "create") {
      // A foreign tenant reintroduced by hook/validator is overwritten
      // with the caller's tenant (direct payloads are rejected earlier,
      // before the hook runs).
      const tenancy = unitTenancy(ctx, unit);
      if (tenancy.isTenancyActive && !tenancy.isBypassed) {
        const members = Array.isArray(tenancy.tenantVal) ? tenancy.tenantVal : [tenancy.tenantVal];
        if (!members.map(String).includes(String(out[tenancy.tenantField]))) {
          delete out[tenancy.tenantField];
        }
      }
      applyWriteTenant(out, tenancy);
      if (config.workflow) out[workflowField()] = workflowInitial();
    } else if (unit.kind === "update") {
      const tenancy = unitTenancy(ctx, unit);
      if (tenancy.isTenancyActive && !tenancy.isBypassed) delete out[tenancy.tenantField];
      if (config.workflow) {
        const field = workflowField();
        if (unit.workflow?.isTransition) {
          out[field] = unit.workflow.targetState;
          const { stateConfig, currentState } = resolveWorkflowState(config.workflow, unit.existing);
          const keep = { ...trustedValues, [field]: out[field] };
          stripDisallowedFields(config, stateConfig, out, field, currentState);
          Object.assign(out, keep);
        } else if (field in out) {
          // Direct status writes outside the transition surface are
          // neutralized here if a hook/validator reintroduced them; a
          // status in the original payload is rejected during prepare.
          delete out[field];
        }
      }
    }
    return out;
  };

  /**
   * The identical prepare sequence for every unit. Mutates `unit` into a
   * prepared unit (`unit.data` = final write payload, `unit.workflow` =
   * evaluation). Throws ApiError/ValidationError on any policy failure;
   * in atomic mode that aborts the call before any write.
   */
  const prepareUnit = async (ctx: any, unit: any, tx: any, stmts: any[], options: any) => {
    const dryRun = options.dryRun === true;
    unit.data = unit.data ? { ...unit.data } : {};
    const rawData = { ...unit.data };

    // 1. Per-record authorize + parent lock.
    if (unit.authorize !== false && (unit.existing || unit.kind === "create")) {
      await checkAccess(ctx.appContext, unit.authorizeAction ?? unit.kind, unit.existing);
    }
    if (unit.existing && checkWorkflowParentLock) {
      await checkWorkflowParentLock(ctx.adapter, unit.existing);
    }

    if (unit.kind === "delete") {
      // Workflow lock (roles + editable state) for deletes.
      await enforceWorkflowMutation(unit.existing, ctx.appContext);
      if (unit.beforeHook && !dryRun) await unit.beforeHook(tx, stmts, unit.data);
      return unit;
    }

    if (unit.kind === "restore") {
      // Restore (epic #384 phase 6): clear the soft-delete stamp. No
      // payload, so no validator/FLAC/workflow-lock — a record deleted
      // from a locked workflow state must still be restorable. Children
      // are not cascaded. Unique-conflict checks live in the handler;
      // the predicate (trashed + tenant/scope) makes concurrent restores
      // conflict instead of double-applying.
      const data: any = { [config.softDelete]: null };
      const ts = getTimestampFields();
      if (ts?.updated) data[ts.updated] = new Date().toISOString();
      if (versionControl) {
        unit.expectedVersion = unit.existing[versionControl.field];
        data[versionControl.field] = nextVersionValue(unit.expectedVersion);
      }
      unit.data = data;
      if (unit.beforeHook && !dryRun) await unit.beforeHook(tx, stmts, unit.data);
      return unit;
    }

    // 2. FLAC sanitize (per row) + plugin write-validation seam.
    let data = await sanitizeWritePayload({ ...unit.data }, ctx.appContext, unit.existing);
    const validationTenancy = unitTenancy(ctx, unit);
    const tenantField = validationTenancy?.tenantField ?? "tenantId";
    const validationTenantRaw =
      unit.tenantOverride ??
      unit.existing?.[tenantField] ??
      data[tenantField] ??
      (Array.isArray(validationTenancy?.tenantVal)
        ? validationTenancy.tenantVal.length === 1
          ? validationTenancy.tenantVal[0]
          : undefined
        : validationTenancy?.tenantVal) ??
      ctx.appContext?.tenantId ??
      ctx.appContext?.user?.tenantId;
    await runWriteValidation(data, unit.kind, {
      tenantId:
        validationTenantRaw === undefined || validationTenantRaw === null || validationTenantRaw === ""
          ? null
          : String(validationTenantRaw),
      appContext: ctx.appContext,
    });

    // 3. Workflow.
    unit.workflow = undefined;
    if (config.workflow) {
      const field = workflowField();
      if (unit.kind === "create") {
        data[field] = workflowInitial();
      } else if (unit.allowWorkflowTransition) {
        const beforeKeys = new Set(Object.keys(data));
        const evaluation = await evaluateWorkflowUpdate(
          globalConfig, config, unit.existing, data, ctx.appContext, ctx.adapter, ctx.c, undefined, unit.id,
          { action: unit.transitionAction, reason: unit.transitionReason, expectedState: unit.expectedState }
        );
        unit.workflow = {
          ...evaluation,
          isTransition: evaluation.isTransitionAttempted && Boolean(evaluation.matchingTransition),
        };
        // Fields the transition contributed are trusted past FLAC.
        unit.trustedFields = {};
        for (const key of Object.keys(data)) {
          if (!beforeKeys.has(key)) unit.trustedFields[key] = data[key];
        }
        if (evaluation.afterTransition) unit.afterTransition = evaluation.afterTransition;
      } else {
        // No direct status changes outside the transition surfaces
        // (PATCH/batch/import included) — checked first so the error is
        // explicit even from a locked state.
        if (field in rawData && rawData[field] !== undefined &&
            String(rawData[field]) !== String(unit.existing[field] ?? workflowInitial())) {
          throw new ApiError(
            403, "WORKFLOW_STATUS_FORBIDDEN",
            `Workflow status cannot be set directly via ${unit.source}; use a workflow transition.`
          );
        }
        const strip = await enforceWorkflowMutation(unit.existing, ctx.appContext, Object.keys(data));
        for (const fieldName of strip) delete data[fieldName];
        delete data[field];
      }
    }

    // 4. Naming series (create only; never consumed by a dry run).
    if (unit.kind === "create" && config.namingSeries && !dryRun) {
      const sField = config.namingSeries.field;
      const allowManual = config.namingSeries.allowManual ?? false;
      if (!allowManual || data[sField] === undefined || data[sField] === null || data[sField] === "") {
        data[sField] = await generateSeriesNumber(data, ctx.appContext, unitTenancy(ctx, unit), tx, options.seriesTracker);
      }
    }

    // 5. Tenant assertion before the hook sees the payload.
    if (unit.kind === "create") applyWriteTenant(data, unitTenancy(ctx, unit));
    else assertTenantImmutable(ctx, unit, data);

    // 6. Before-hook (skipped in dry run: hooks may have side effects).
    if (unit.beforeHook && !dryRun) {
      const hooked = await unit.beforeHook(tx, stmts, data);
      if (hooked) {
        data = hooked;
        // A hook may also reshape nested relation payloads.
        if (relationNames().some((n) => n in hooked)) unit.relationsData = hooked;
      }
    }

    // 7. Validator. Relation payloads are not table columns; they travel
    //    separately (unit.relationsData) and are written by syncRelations.
    let validated: any;
    if (unit.skipValidator || !config.validator) {
      validated = { ...data };
    } else {
      const validators = resolveValidators(config.validator);
      validated = await validateWith(unit.kind === "create" ? validators.create : validators.update, data);
    }
    for (const name of relationNames()) delete validated[name];

    // 8. Post-validation re-sanitize: FLAC + tenant + workflow + status.
    validated = await resanitize(ctx, unit, validated);

    // 9. Unchanged detection (import): compared before timestamps/version
    //    mutation, against the validated payload.
    if (unit.detectUnchanged && unit.kind === "update" && !unit.hasRelations) {
      const keys = Object.keys(validated).filter((k) => k !== versionControl?.field);
      if (keys.every((k) => validated[k] === unit.existing[k])) {
        unit.unchanged = true;
        unit.data = validated;
        return unit;
      }
    }

    // 10. Timestamps + OCC version bump.
    const ts = getTimestampFields();
    if (ts) {
      const now = new Date().toISOString();
      if (unit.kind === "create" && ts.created && !(ts.created in validated)) validated[ts.created] = now;
      if (ts.updated) validated[ts.updated] = now;
    }
    if (versionControl && unit.kind === "update") {
      const vField = versionControl.field;
      if (unit.requireVersion) {
        unit.expectedVersion = requireExpectedVersion(rawData, vField);
      } else if (unit.expectedVersion === undefined) {
        unit.expectedVersion = unit.existing[vField];
      }
      validated[vField] = nextVersionValue(unit.expectedVersion);
    }

    unit.data = validated;
    return unit;
  };

  /** Relation statements for one unit (one writer for every surface). */
  const relationStmts = async (ctx: any, unit: any, tx: any, parentId: any) => {
    const stmts: any[] = [];
    if (!config.relations || !unit.relationsData) return stmts;
    const tenancy = unitTenancy(ctx, unit);
    for (const rel of config.relations.many ?? []) {
      if (Array.isArray(unit.relationsData[rel.name])) {
        stmts.push(...await syncRelations(
          tx, rel, parentId, unit.relationsData[rel.name], false, tenancy, ctx.appContext,
          unit.kind === "create" ? { forceStrategy: "append" } : undefined
        ));
      }
    }
    for (const rel of config.relations.pivots ?? []) {
      if (Array.isArray(unit.relationsData[rel.name])) {
        stmts.push(...await syncRelations(
          tx, rel, parentId, unit.relationsData[rel.name], true, tenancy, ctx.appContext,
          unit.kind === "create" ? { forceStrategy: "append" } : undefined
        ));
      }
    }
    return stmts;
  };

  /** Workflow cascade statements for a transition unit. */
  const cascadeStmts = async (ctx: any, unit: any, tx: any) => {
    const stmts: any[] = [];
    const transition = unit.workflow?.matchingTransition;
    if (!transition?.cascade?.length) return stmts;
    const ops = tx.getOperators();
    for (const cas of transition.cascade) {
      const rel = config.relations?.many?.find((r: any) => r.name === cas.relation);
      if (!rel) {
        throw new ApiError(500, "CONFIG_ERROR", `Relation '${cas.relation}' not found in resource '${config.name}' relations.many.`);
      }
      const setValues = typeof cas.set === "function" ? await cas.set(ctx.appContext, unit.existing) : cas.set;
      if (setValues && Object.keys(setValues).length > 0) {
        stmts.push(tx.getDb().update(rel.table).set(setValues).where(ops.eq(ctx.adapter.getColumn(rel.table, rel.foreignKey), unit.id)));
      }
    }
    return stmts;
  };

  const updatePredicate = (ctx: any, unit: any, tx: any) => {
    let predicate = unit.predicate;
    // Workflow compare-and-swap: the row must still be in the state the
    // transition was evaluated against, so two concurrent transitions
    // cannot both win. Combined with the version condition below when
    // versionControl is configured.
    if (config.workflow && unit.kind === "update" && unit.workflow?.isTransition) {
      const ops = tx.getOperators();
      const stateCondition = ops.eq(
        ctx.adapter.getColumn(config.table as any, workflowField()),
        unit.workflow.currentState
      );
      predicate = predicate ? ops.and(predicate, stateCondition) : stateCondition;
    }
    if (versionControl && (unit.kind === "update" || unit.kind === "restore") && unit.expectedVersion !== undefined) {
      const ops = tx.getOperators();
      const versionCondition = ops.eq(ctx.adapter.getColumn(config.table as any, versionControl.field), unit.expectedVersion);
      predicate = predicate ? ops.and(predicate, versionCondition) : versionCondition;
    }
    return predicate;
  };

  /** Imperative execution of prepared units inside a transaction. */
  const executeImperative = async (ctx: any, units: any[], tx: any) => {
    const written: Array<{ unit: any; record: any }> = [];
    for (const unit of units) {
      if (unit.unchanged) continue;
      let record: any;
      if (unit.kind === "create") {
        record = await tx.insert(config.table, unit.data);
        for (const stmt of await relationStmts(ctx, unit, tx, record.id)) await stmt;
      } else if (unit.kind === "update") {
        if (Object.keys(unit.data).length > 0) {
          let query: any = tx.updateStmt(config.table, unit.id, unit.data);
          const predicate = updatePredicate(ctx, unit, tx);
          if (predicate) query = query.where(predicate);
          const results = await query;
          record = Array.isArray(results) ? results[0] : results;
          if (!record) {
            if (unit.workflow?.isTransition) {
              throw new ApiError(409, "WORKFLOW_STATE_CHANGED",
                `Document state changed concurrently; transition '${unit.workflow.action}' was not applied.`,
                { action: unit.workflow.action, expectedState: unit.workflow.currentState });
            }
            if (versionControl) {
              throw occFailedError({
                currentVersion: unit.existing?.[versionControl.field],
                expectedVersion: unit.expectedVersion,
              });
            }
            throw ApiError.notFound();
          }
        } else {
          record = unit.existing;
        }
        for (const stmt of await relationStmts(ctx, unit, tx, unit.id)) await stmt;
        for (const stmt of await cascadeStmts(ctx, unit, tx)) await stmt;
      } else if (unit.kind === "restore") {
        let query: any = tx.updateStmt(config.table, unit.id, unit.data);
        const predicate = updatePredicate(ctx, unit, tx);
        if (predicate) query = query.where(predicate);
        const results = await query;
        record = Array.isArray(results) ? results[0] : results;
        if (!record) {
          throw new ApiError(409, "RESTORE_CONFLICT",
            "Record was already restored or changed concurrently.");
        }
      } else {
        // delete
        if (config.softDelete) {
          await tx.update(config.table, unit.id, { [config.softDelete]: new Date().toISOString() }, unit.predicate);
        } else {
          await tx.delete(config.table, unit.id, true, unit.predicate);
        }
        record = unit.existing;
      }
      unit.outboxEntry = await effects.persistUnitOutbox(ctx, unit, record, tx);
      if (unit.afterHook) await unit.afterHook(tx, record);
      written.push({ unit, record });
    }
    return written;
  };

  /**
   * Batch-strategy execution: every unit becomes statements in one
   * driver batch. Returns null when a unit cannot be batched (create
   * whose generated id is needed by relations/outbox but cannot be
   * referenced), so the caller falls back to the imperative path.
   */
  const executeBatch = async (ctx: any, units: any[], tx: any, hookStmts: any[]) => {
    const stmts: any[] = [...hookStmts];
    const slots: Array<{ unit: any; stmtIndex: number; outboxEntry?: any }> = [];
    for (const unit of units) {
      if (unit.unchanged) continue;
      const needsParentId = unit.kind === "create" &&
        (relationNames().some((n) => Array.isArray(unit.relationsData?.[n])) || effects.shouldOutboxUnit(unit));
      const batchParentId = unit.data?.id ?? (needsParentId ? tx.parentIdExpression?.(config.table) : undefined);
      if (needsParentId && batchParentId === undefined) return null;

      let stmtIndex = -1;
      if (unit.kind === "create") {
        stmtIndex = stmts.length;
        stmts.push(tx.insertStmt(config.table, unit.data));
        stmts.push(...await relationStmts(ctx, unit, tx, batchParentId));
      } else if (unit.kind === "update") {
        if (Object.keys(unit.data).length > 0) {
          let stmt: any = tx.updateStmt(config.table, unit.id, unit.data);
          const predicate = updatePredicate(ctx, unit, tx);
          if (predicate) stmt = stmt.where(predicate);
          stmtIndex = stmts.length;
          stmts.push(stmt);
        }
        stmts.push(...await relationStmts(ctx, unit, tx, unit.id));
        stmts.push(...await cascadeStmts(ctx, unit, tx));
      } else if (unit.kind === "restore") {
        let stmt: any = tx.updateStmt(config.table, unit.id, unit.data);
        const predicate = updatePredicate(ctx, unit, tx);
        if (predicate) stmt = stmt.where(predicate);
        stmtIndex = stmts.length;
        stmts.push(stmt);
      } else {
        stmtIndex = stmts.length;
        if (config.softDelete) {
          let stmt: any = tx.updateStmt(config.table, unit.id, { [config.softDelete]: new Date().toISOString() });
          if (unit.predicate) stmt = stmt.where(unit.predicate);
          stmts.push(stmt);
        } else {
          let stmt: any = tx.deleteStmt(config.table, unit.id);
          if (unit.predicate) stmt = stmt.where(unit.predicate);
          stmts.push(stmt);
        }
      }
      const slot: any = { unit, stmtIndex };
      // Outbox sinks may enlist a statement in this batch; entries are
      // created for every unit before the batch runs, and only after all
      // units prepared successfully.
      slot.outboxEntry = await effects.persistUnitOutbox(
        ctx, unit,
        unit.kind === "create"
          ? { ...unit.data, id: unit.data?.id ?? batchParentId }
          : unit.kind === "update"
            ? { ...unit.existing, ...unit.data, id: unit.id }
            : unit.existing,
        tx, stmts
      );
      slots.push(slot);
    }

    const results = stmts.length > 0 ? await tx.batch(stmts) : [];
    const written: Array<{ unit: any; record: any }> = [];
    for (const slot of slots) {
      const { unit } = slot;
      let record: any;
      if (unit.kind === "delete") {
        record = unit.existing;
      } else if (slot.stmtIndex >= 0) {
        const raw = results[slot.stmtIndex];
        record = Array.isArray(raw) ? raw[0] : raw;
        if (!record && unit.kind === "restore") {
          throw new ApiError(409, "RESTORE_CONFLICT",
            "Record was already restored or changed concurrently.");
        }
        if (!record && unit.kind === "update") {
          if (unit.workflow?.isTransition) {
            throw new ApiError(409, "WORKFLOW_STATE_CHANGED",
              `Document state changed concurrently; transition '${unit.workflow.action}' was not applied.`,
              { action: unit.workflow.action, expectedState: unit.workflow.currentState });
          }
          if (versionControl) {
            throw occFailedError({
              currentVersion: unit.existing?.[versionControl.field],
              expectedVersion: unit.expectedVersion,
            });
          }
          throw ApiError.notFound();
        }
        if (!record && unit.kind === "create") record = unit.data;
      } else {
        record = unit.existing;
      }
      if (slot.outboxEntry && record?.id !== undefined) {
        slot.outboxEntry.recordId = record.id;
        if (slot.outboxEntry.payload) {
          slot.outboxEntry.payload.id = record.id;
          if (unit.kind === "create") slot.outboxEntry.payload.data = projectSystemRecord(config, record);
        }
      }
      unit.outboxEntry = slot.outboxEntry;
      if (unit.afterHook) await unit.afterHook(tx, record);
      written.push({ unit, record });
    }
    return written;
  };

  /**
   * Executes write units through the shared sequence.
   *
   * options: { atomicity: "atomic"|"partial", dryRun, event, invalidateCache,
   *            beforeAll(tx, stmts, units) -> units|void, afterAll(tx, written),
   *            seriesTracker }
   * `beforeAll` is the batch-hook seam: it may substitute ids/data, and the
   * substituted units are then prepared (authorized etc.) from scratch —
   * hook substitution can never smuggle unchecked rows past policy.
   *
   * Returns { written: [{unit, record}], outcomes } where outcomes align
   * with the input units: { unit, status: "written"|"unchanged"|"error",
   * record?, error? }.
   */
  /**
   * Batch-strategy drivers get one driver batch instead of a transaction
   * wrapper, unless a create needs its generated id (relations/outbox)
   * and the adapter cannot reference it inside a batch — then the
   * imperative path needs a real transaction.
   */
  const needsForcedTransaction = (ctx: any, units: any[]) => {
    if (resolveStrategy(ctx.adapter) !== "batch") return false;
    return units.some((unit) =>
      unit.kind === "create" && unit.data?.id == null &&
      (relationNames().some((n) => Array.isArray(unit.relationsData?.[n])) || effects.shouldOutboxUnit(unit)) &&
      !ctx.adapter.parentIdExpression?.(config.table)
    );
  };

  const executeWrites = async (ctx: any, units: any[], options: any = {}) => {
    const atomicity = options.atomicity ?? "atomic";
    const dryRun = options.dryRun === true;

    if (dryRun) {
      const outcomes: any[] = [];
      for (const unit of units) {
        try {
          await prepareUnit(ctx, unit, ctx.adapter, [], options);
          outcomes.push({ unit, status: unit.unchanged ? "unchanged" : "written" });
        } catch (error) {
          if (atomicity === "atomic") throw error;
          outcomes.push({ unit, status: "error", error });
        }
      }
      return { written: [], outcomes };
    }

    if (atomicity === "partial") {
      const written: Array<{ unit: any; record: any }> = [];
      const outcomes: any[] = [];
      for (const unit of units) {
        try {
          const unitWritten = await runTransaction(ctx.c, async (tx: any) => {
            const stmts: any[] = [];
            await prepareUnit(ctx, unit, tx, stmts, options);
            if (unit.unchanged) return [];
            const strategy = resolveStrategy(tx);
            if (strategy === "batch") {
              const batched = await executeBatch(ctx, [unit], tx, stmts);
              if (batched) return batched;
            }
            return executeImperative(ctx, [unit], tx);
          }, needsForcedTransaction(ctx, [unit]));
          written.push(...unitWritten);
          outcomes.push({
            unit,
            status: unit.unchanged ? "unchanged" : "written",
            record: unitWritten[0]?.record,
          });
        } catch (error) {
          outcomes.push({ unit, status: "error", error });
        }
      }
      await runAfterCommit(ctx, written, options);
      return { written, outcomes };
    }

    // Atomic: one transaction / one driver batch for the whole call.
    const written = await runTransaction(ctx.c, async (tx: any) => {
      const stmts: any[] = [];
      let effectiveUnits = units;
      if (options.beforeAll) {
        const substituted = await options.beforeAll(tx, stmts, units);
        if (substituted) effectiveUnits = substituted;
      }
      // Prepare every unit before writing any: a policy failure on unit N
      // must not leave units 1..N-1 written (batch atomicity), and no
      // outbox entry is persisted for a call that fails preparation.
      for (const unit of effectiveUnits) {
        await prepareUnit(ctx, unit, tx, stmts, options);
      }
      const strategy = resolveStrategy(tx);
      let result: Array<{ unit: any; record: any }> | null = null;
      if (strategy === "batch") {
        result = await executeBatch(ctx, effectiveUnits, tx, stmts);
      }
      if (!result) {
        result = await executeImperative(ctx, effectiveUnits, tx);
      }
      if (options.afterAll) await options.afterAll(tx, result);
      return result;
    }, needsForcedTransaction(ctx, units));

    await runAfterCommit(ctx, written, options);
    const writtenUnits = new Set(written.map(({ unit }: any) => unit));
    return {
      written,
      outcomes: units.map((unit) => ({
        unit,
        status: unit.unchanged ? "unchanged" : writtenUnits.has(unit) ? "written" : "unchanged",
        record: written.find((w: any) => w.unit === unit)?.record,
      })),
    };
  };

  const runAfterCommit = async (ctx: any, written: Array<{ unit: any; record: any }>, options: any) => {
    for (const { unit, record } of written) {
      if (unit.afterTransition) await unit.afterTransition(record);
    }
    await effects.runPostCommitEffects(ctx, written, options);
  };

  return { executeWrites, prepareUnit, effects };
}
