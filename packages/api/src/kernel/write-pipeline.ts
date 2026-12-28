import { ApiError, errorChainMatches } from "../utils/errors.js";
import { stampForColumn, coerceForColumn, valuesEqual } from "./column-values.js";
import { projectSystemRecord } from "./project-system.js";
import { applyWriteTenant } from "../policy/write-tenancy.js";
import { resolveValidators, validateWith } from "../kernel/validation.js";
import { evaluateWorkflowUpdate } from "../policy/workflow-update.js";
import { resolveWorkflowState, stripDisallowedFields } from "../policy/workflow.js";
import { syncRelations } from "./relations.js";
import { createWriteEffects } from "./write-effects.js";
import {
  requireExpectedVersion,
  nextVersionValue,
  occFailedError,
} from "../policy/occ.js";
import { assumedCapabilities, normalizeWriteResult } from "../data/base.js";
import {
  planMultiRowChunks, resolveMaxParams, extractReturnedRows, mapReturnedRows,
} from "./multi-row-insert.js";
import { createRequestContext, flushAfterCommit, discardAfterCommit } from "../data/post-commit.js";
import { isRecordIndependentFieldRule } from "../policy/access/field.js";
import {
  resolveWriteGuardShape,
  type WriteGuardShape,
} from "../schema/write-guard.js";
import { checkConstraints, mapConstraintError } from "./constraints.js";

/**
 * The shared write pipeline (epic #384 phase 3).
 *
 * Before this module every write surface — create, update, delete,
 * batch-update, batch-delete, import rows and sync-downstream —
 * hand-rolled its own authorize → FLAC → workflow → validator → hook →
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
 *
 * Atomicity truth (P0.2 / H4, H22): CAS-bearing units (update/delete/
 * restore — scope, version or workflow-state predicate) execute either
 * inside a real interactive transaction, or in a driver batch preceded
 * by a write-guard statement whose CHECK constraint aborts the whole
 * batch on mismatch, or not at all: a batch driver with neither is
 * refused with ATOMIC_BATCH_GUARD_REQUIRED before prepare, so no hooks
 * or naming numbers are consumed. Write outcomes are consumed only as
 * normalized WriteResults — affectedRows === 0 is a CAS miss, never a
 * false success with phantom outbox/audit effects.
 *
 * Transactional posting seam: when the workflow configures
 * `transactionalAfterTransition`, transition units always execute
 * imperatively inside a real interactive transaction (route
 * selection forces one whatever the configured strategy — batch,
 * none or transaction — and whatever the write-guard config), and
 * the hook runs per unit after the update, relation sync, cascade
 * and outbox persistence, before commit. A throw rolls back the
 * whole call (batch-transition included). Drivers without an
 * interactive async transaction (D1/neon-http/sqlite-proxy batch,
 * synchronous better-sqlite3/bun-sqlite/sql-js) refuse transition
 * units BEFORE prepare with TRANSACTIONAL_TRANSITION_UNSUPPORTED:
 * no pretend transactional posting on batch drivers, and no
 * statement-enlistment variant is built (design discussion).
 * `afterTransition` is unchanged: post-commit, non-transactional.
 */
export function createWritePipeline(deps: any) {
  const {
    config, globalConfig, checkAccess, checkWorkflowParentLock,
    enforceWorkflowMutation, sanitizeWritePayload, evaluateFieldRule, runWriteValidation,
    generateSeriesNumber, getTimestampFields, resolveStrategy,
    runTransaction, versionControl, assertBatchOutboxEnlistment,
  } = deps;
  const effects = createWriteEffects(deps);

  const workflowField = () => config.workflow?.field ?? "status";
  // Column-aware stamping: date-mode timestamp columns (pg/mysql
  // timestamp/datetime, sqlite integer timestamp) take a Date;
  // string-mode/text columns take an ISO string. A blanket ISO string
  // crashed the pg/mysql date-mode mapper (value.toISOString is not a
  // function) on every create/update/soft-delete.
  const stamp = (ctx: any, field: string) =>
    stampForColumn(ctx.adapter.getColumn?.(config.table, field));
  // One record-independent write-FLAC decision map per request ctx,
  // shared by every unit in a batch (sanitize + resanitize).
  const flacWriteHoist = (ctx: any): Map<string, Promise<boolean>> =>
    (ctx.flacWriteHoist ??= new Map());
  const workflowInitial = () => config.workflow?.initial ?? "draft";
  const relationNames = (): string[] => [
    ...((config.relations?.many ?? []).map((r: any) => r.name)),
    ...((config.relations?.pivots ?? []).map((r: any) => r.name)),
  ];

  /**
   * A payload `metadata` object on a metadata-enabled resource is
   * payload-owned plugin data: validated in prepare, stripped from
   * the record write, and persisted through the writeSink seam in
   * the same transaction/batch (see write-effects persistUnitWrite).
   * Before prepare the payload still lives on unit.data; afterwards
   * on unit.rawData (the client's original, authoritative values).
   */
  const hasMetadataPayload = (unit: any): boolean => {
    if (config.metadata !== true) return false;
    const payload = unit.rawData ?? unit.data;
    return (
      payload !== null &&
      typeof payload === "object" &&
      "metadata" in payload &&
      payload.metadata !== undefined &&
      payload.metadata !== null
    );
  };

  /**
   * Kernel-managed ("system-only") fields: values the kernel itself
   * stamps or owns, never the client — `hidden` fields (projection
   * discipline: always stripped, no opt-in), the soft-delete stamp,
   * the OCC version field, and the configured timestamp fields.
   * A field is system-only only when the kernel manages it: a plain
   * `version`/`createdAt` column with no versionControl/timestamps
   * config stays an ordinary business field. Stripped from the raw
   * client payload before FLAC/validator and again in resanitize, so
   * no client payload or validator transform can mass-assign them.
   * The one deliberate exception is a before-hook (trusted server
   * code) setting a `hidden` field: that is server generation of a
   * secret column, preserved through resanitize via `keep`. The one
   * exception is the version field on an update payload, which is
   * the expected-version *input* to OCC — it is checked against the
   * stored value and overwritten with the next version, never
   * written as supplied.
   */
  const systemFields = (): Set<string> => {
    const fields = new Set<string>((config.hidden as string[] | undefined) ?? []);
    if (config.softDelete) fields.add(config.softDelete);
    if (versionControl) fields.add(versionControl.field);
    const ts = getTimestampFields();
    if (ts?.created) fields.add(ts.created);
    if (ts?.updated) fields.add(ts.updated);
    return fields;
  };

  const stripSystemFields = (unit: any, data: any, keep?: Set<string>) => {
    if (!data || typeof data !== "object") return data;
    for (const field of systemFields()) {
      if (keep?.has(field)) continue;
      if (unit.kind === "update" && versionControl && field === versionControl.field) {
        continue; // expected-version input; overwritten in prepare step 10
      }
      delete data[field];
    }
    return data;
  };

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
  const resanitize = async (ctx: any, unit: any, data: any, keepSecrets?: Set<string>) => {
    const trusted = unit.trustedFields ?? {};
    const trustedValues: Record<string, any> = {};
    for (const key of Object.keys(trusted)) {
      if (key in data) trustedValues[key] = data[key];
    }
    const out = { ...data };
    if (config.fields) {
      for (const [fieldName, rule] of Object.entries(config.fields as Record<string, any>)) {
        if (rule.write !== undefined && fieldName in out && !(fieldName in trustedValues) && !keepSecrets?.has(fieldName)) {
          let allowed: boolean;
          if (isRecordIndependentFieldRule(rule.write, globalConfig)) {
            const hoist = flacWriteHoist(ctx);
            let decision = hoist.get(fieldName);
            if (!decision) {
              decision = evaluateFieldRule(rule.write, ctx.appContext) as Promise<boolean>;
              hoist.set(fieldName, decision);
            }
            allowed = await decision;
          } else {
            allowed = await evaluateFieldRule(rule.write, ctx.appContext, unit.existing);
          }
          if (!allowed) delete out[fieldName];
        }
      }
    }
    Object.assign(out, trustedValues);

    // System fields are never payload-written, on any unit kind.
    if (unit.kind !== "create") {
      if ("id" in out && String(out.id) !== String(unit.id)) delete out.id;
    }
    stripSystemFields(unit, out, keepSecrets);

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
    unit.rawData = rawData;

    // 1. Per-record authorize + parent lock.
    if (unit.authorize !== false && (unit.existing || unit.kind === "create")) {
      await checkAccess(ctx.appContext, unit.authorizeAction ?? unit.kind, unit.existing);
    }
    if (unit.existing && checkWorkflowParentLock) {
      await checkWorkflowParentLock(tx, unit.existing);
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
      if (ts?.updated) data[ts.updated] = stamp(ctx, ts.updated);
      if (versionControl) {
        unit.expectedVersion = unit.existing[versionControl.field];
        data[versionControl.field] = nextVersionValue(unit.expectedVersion);
      }
      unit.data = data;
      if (unit.beforeHook && !dryRun) await unit.beforeHook(tx, stmts, unit.data);
      return unit;
    }

    // 2. System-only fields are stripped first (never client-written,
    //    with or without a validator), then FLAC sanitize (per row) +
    //    plugin write-validation seam.
    const data = await sanitizeWritePayload(
      stripSystemFields(unit, { ...unit.data }),
      ctx.appContext, unit.existing, flacWriteHoist(ctx)
    );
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
    unit.metadataTenantId =
      validationTenantRaw === undefined || validationTenantRaw === null || validationTenantRaw === ""
        ? null
        : String(validationTenantRaw);
    await runWriteValidation(data, unit.kind, {
      tenantId: unit.metadataTenantId,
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
          globalConfig, config, unit.existing, data, ctx.appContext, tx, ctx.c, undefined, unit.id,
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
        if (evaluation.transactionalAfterTransition) {
          unit.transactionalAfterTransition = evaluation.transactionalAfterTransition;
        }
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

    // 5. Tenant assertion before the validator/hook see the payload.
    if (unit.kind === "create") applyWriteTenant(data, unitTenancy(ctx, unit));
    else assertTenantImmutable(ctx, unit, data);

    // 6. Validator FIRST (true-gaps v3): guard hooks receive
    //    validated, normalized data and never re-check raw scalars
    //    or answer 409 for input that is really a 400. Relation
    //    payloads are not table columns; they travel separately
    //    (unit.relationsData) and are written by syncRelations.
    //    `hidden` fields were stripped above, so the validator
    //    never sees a client-supplied secret; `writeOnly` fields
    //    are present, so a required password validates normally.
    let validated: any;
    if (unit.skipValidator || !config.validator) {
      validated = { ...data };
    } else {
      const validators = resolveValidators(config.validator);
      validated = await validateWith(unit.kind === "create" ? validators.create : validators.update, data);
    }
    // Relation payloads travel separately for the write, but the
    // hook still sees them (it may reshape nested children).
    const relationValues: Record<string, any> = {};
    for (const name of relationNames()) {
      if (name in validated) relationValues[name] = validated[name];
      else if (unit.relationsData && name in unit.relationsData) {
        relationValues[name] = unit.relationsData[name];
      }
      delete validated[name];
    }
    // Re-sanitize the validator output before the hook: a transform
    // or default cannot reintroduce a FLAC-denied/system field.
    validated = await resanitize(ctx, unit, validated);
    if (config.metadata === true) delete validated.metadata;

    // 7. Before-hook (skipped in dry run: hooks may have side
    //    effects). Trusted server code: its return is re-sanitized
    //    (FLAC/tenant/workflow) but not re-validated, and it MAY set
    //    `hidden` (server-generated secret) and transform
    //    `writeOnly` (hashing) — those fields are preserved through
    //    the final re-sanitize. A hook that needs a field the
    //    validator requires must let the validator supply/default
    //    it; hooks enrich validated data, they no longer feed it.
    const keepSecrets = new Set<string>();
    if (unit.beforeHook && !dryRun) {
      const hooked = await unit.beforeHook(tx, stmts, { ...validated, ...relationValues });
      if (hooked) {
        validated = { ...hooked };
        // A hook may also reshape nested relation payloads.
        if (relationNames().some((n) => n in hooked)) unit.relationsData = hooked;
      }
      for (const field of [
        ...((config.hidden as string[] | undefined) ?? []),
        ...((config.writeOnly as string[] | undefined) ?? []),
      ]) {
        if (field in validated) keepSecrets.add(field);
      }
      for (const name of relationNames()) delete validated[name];
      validated = await resanitize(ctx, unit, validated, keepSecrets);
    }

    // 8. Declarative unique/reference checks on the final values.
    //    Skipped in dry run only for references/unique DB reads?
    //    No: a dry run must report the same conflicts, so checks run
    //    (they are reads). The seen-set is per executeWrites call.
    if (!unit.skipConstraints) {
      options.constraintSeen ??= new Set<string>();
      await checkConstraints(config, ctx, unit, tx, validated, options.constraintSeen);
    }
    // Payload metadata is not a record column: it persists through
    // the writeSink seam, never through the resource table. A hook or
    // validator reintroducing it does not change the authoritative
    // client payload captured on unit.rawData.
    if (config.metadata === true) delete validated.metadata;

    // 9. Unchanged detection (import): compared before timestamps/version
    //    mutation, against the validated payload.
    if (unit.detectUnchanged && unit.kind === "update" && !unit.hasRelations && !hasMetadataPayload(unit)) {
      const keys = Object.keys(validated).filter((k) => k !== versionControl?.field);
      // Type-aware: Date vs ISO string, decimal "1.50" vs 1.5 and
      // bigint-string vs payload must not read as "changed".
      if (keys.every((k) => valuesEqual(validated[k], unit.existing[k]))) {
        unit.unchanged = true;
        unit.data = validated;
        return unit;
      }
    }

    // 10. Timestamps + OCC version bump.
    const ts = getTimestampFields();
    if (ts) {
      const now = new Date();
      if (unit.kind === "create" && ts.created) {
        validated[ts.created] = stampForColumn(ctx.adapter.getColumn?.(config.table, ts.created), now);
      }
      if (ts.updated) {
        validated[ts.updated] = stampForColumn(ctx.adapter.getColumn?.(config.table, ts.updated), now);
      }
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
      const versionColumn = ctx.adapter.getColumn(config.table as any, versionControl.field);
      const versionCondition = ops.eq(versionColumn, coerceForColumn(versionColumn, unit.expectedVersion));
      predicate = predicate ? ops.and(predicate, versionCondition) : versionCondition;
    }
    return predicate;
  };

  /** The CAS predicate for a unit: scope + workflow state + version. */
  const casPredicate = (ctx: any, unit: any, tx: any) =>
    unit.kind === "delete" ? unit.predicate : updatePredicate(ctx, unit, tx);

  /** Error for a CAS miss, per unit kind. Never embeds the record. */
  const casMissError = (unit: any) => {
    if (unit.kind === "restore") {
      return new ApiError(409, "RESTORE_CONFLICT",
        "Record was already restored or changed concurrently.");
    }
    if (unit.workflow?.isTransition) {
      return new ApiError(409, "WORKFLOW_STATE_CHANGED",
        `Document state changed concurrently; transition '${unit.workflow.action}' was not applied.`,
        { action: unit.workflow.action, expectedState: unit.workflow.currentState });
    }
    if (versionControl && unit.kind === "update") {
      return occFailedError({
        currentVersion: unit.existing?.[versionControl.field],
        expectedVersion: unit.expectedVersion,
      });
    }
    return ApiError.notFound();
  };

  const isCasUnit = (unit: any) => unit.kind !== "create" && !unit.unchanged;

  const guardConfig = () =>
    config.atomicity?.writeGuard ?? globalConfig?.atomicity?.writeGuard;

  const guardTable = (): string | undefined => {
    const guard = guardConfig();
    if (!guard) return undefined;
    return guardShape().tableName;
  };

  /** Resolved guard table/column names (mapping-aware). */
  const guardShape = (adapter?: any): WriteGuardShape => {
    const guard = guardConfig();
    const dialect = adapter?.getDialect?.() ?? "sqlite";
    return resolveWriteGuardShape(dialect, {
      ...(typeof guard === "object" ? guard : {}),
      tablePrefix:
        (typeof guard === "object" ? guard.tablePrefix : undefined) ??
        globalConfig?.tablePrefix ??
        config.tablePrefix,
    });
  };

  /**
   * Pre-prepare atomicity routing for CAS-bearing units on the batch
   * strategy. Returns true when the call must run in a real transaction
   * instead of a driver batch. Throws ATOMIC_BATCH_GUARD_REQUIRED when
   * the driver can batch but cannot transact and no guard is configured
   * — before prepare, so no hooks/naming numbers are consumed.
   */
  const casRoute = (ctx: any, units: any[]): boolean => {
    if (resolveStrategy(ctx.adapter) !== "batch") return false;
    if (!units.some(isCasUnit)) return false;
    if (guardTable()) {
      if (typeof ctx.adapter.guardStatement !== "function") {
        throw new ApiError(500, "ATOMIC_BATCH_GUARD_UNSUPPORTED",
          "atomicity.writeGuard is configured but this adapter cannot build a " +
          "guard statement. Use the Drizzle adapter or a real transaction strategy.");
      }
      assertBatchOutboxEnlistment?.();
      return false;
    }
    if (assumedCapabilities(ctx.adapter).interactiveTransaction) return true;
    throw new ApiError(500, "ATOMIC_BATCH_GUARD_REQUIRED",
      "This driver executes batches atomically but has no interactive " +
      "transactions, so a compare-and-swap write cannot be made atomic " +
      "without the write-guard table. Create write_guards (see " +
      "schema factories / README) and set atomicity: { writeGuard: true }, " +
      "or use a driver with interactive transactions. Nothing was written.");
  };

  /**
   * Transactional posting routing. A unit is transactional when the
   * workflow configures `transactionalAfterTransition` and the unit
   * drives a transition (the transition surfaces only — creates,
   * PATCH, import etc. never fire the hook and keep normal routing,
   * including on D1). Such units require a real interactive async
   * transaction; batch-only and synchronous drivers refuse BEFORE
   * prepare, so no hook runs and no naming number is consumed. The
   * write-guard table does not satisfy this: it makes the CAS
   * atomic in a driver batch but cannot run imperative posting
   * logic between statements.
   */
  const isTransactionalUnit = (unit: any) =>
    unit.allowWorkflowTransition === true &&
    typeof config.workflow?.hooks?.transactionalAfterTransition === "function";

  const assertTransactionalSupported = (ctx: any, units: any[]) => {
    if (!units.some(isTransactionalUnit)) return;
    const caps = assumedCapabilities(ctx.adapter);
    if (caps.interactiveTransaction && caps.asyncInteractiveTransaction !== false) return;
    throw new ApiError(500, "TRANSACTIONAL_TRANSITION_UNSUPPORTED",
      `workflow.hooks.transactionalAfterTransition requires a real interactive ` +
      `transaction, but driver "${caps.driver}" has none (batch-only drivers ` +
      `such as D1/neon-http/sqlite-proxy execute statement lists atomically ` +
      `without reading between statements, and synchronous drivers such as ` +
      `better-sqlite3 cannot host async logic inside a transaction). ` +
      `Honocube does not pretend transactional posting works there — the ` +
      `write-guard table cannot run posting logic, and a ` +
      `statement-enlistment variant is a design discussion, not built. ` +
      `Use a driver with interactive transactions (libSQL, PostgreSQL, ` +
      `MySQL) for this resource, or remove the hook and post from ` +
      `afterTransition/outbox consumers instead. Nothing was written, ` +
      `no hook ran and no naming-series number was consumed.`);
  };

  /** WriteResult helpers with a legacy-adapter fallback. */
  const insertResult = async (tx: any, data: any) =>
    typeof tx.insertResult === "function"
      ? tx.insertResult(config.table, data)
      : normalizeWriteResult(await tx.insert(config.table, data));
  const updateResult = async (tx: any, unit: any, data: any, predicate: any) =>
    typeof tx.updateResult === "function"
      ? tx.updateResult(config.table, unit.id, data, predicate)
      : normalizeWriteResult(await tx.update(config.table, unit.id, data, predicate));
  const deleteResult = async (tx: any, unit: any) =>
    typeof tx.deleteResult === "function"
      ? tx.deleteResult(config.table, unit.id, true, unit.predicate)
      : normalizeWriteResult(await tx.delete(config.table, unit.id, true, unit.predicate));

  const hasRelationData = (unit: any) =>
    relationNames().some((n) => Array.isArray(unit.relationsData?.[n]));

  /**
   * Safe-subset gate for collapsing consecutive atomic create units
   * into chunked multi-row INSERTs (see multi-row-insert.ts). Every
   * condition must hold; anything else keeps the per-row path:
   * adapter opt-in (`insertManyStmt` for driver batches,
   * `insertMany` imperatively — custom adapters without them are
   * untouched), no relation payload, no outbox enlistment, and a
   * returning dialect or a client id on the row. A unit whose
   * record identity is consumed per-unit (after-hook, audit diff)
   * additionally needs the client id, because RETURNING order is
   * not a contract — position mapping is only for units where
   * nothing needs to know which returned row was theirs.
   * Partial/import execution never reaches a multi-unit call here
   * (one unit per transaction), so it is excluded by construction.
   */
  const multiRowEligible = (tx: any, caps: any, mode: "batch" | "imperative") =>
    (unit: any): boolean => {
      if (unit.kind !== "create" || unit.unchanged) return false;
      if (mode === "batch"
        ? typeof tx.insertManyStmt !== "function"
        : typeof tx.insertMany !== "function") return false;
      if (hasRelationData(unit)) return false;
      if (hasMetadataPayload(unit)) return false;
      if (effects.shouldOutboxUnit(unit)) return false;
      const hasClientId = unit.data?.id !== undefined && unit.data?.id !== null;
      if (!caps.returning && !hasClientId) return false;
      if (!hasClientId && (unit.afterHook || effects.shouldAuditUnit(unit))) return false;
      return true;
    };

  /** Imperative execution of prepared units inside a transaction. */
  const executeImperative = async (ctx: any, units: any[], tx: any) => {
    const written: Array<{ unit: any; record: any }> = [];
    const caps = assumedCapabilities(tx);
    const eligible = multiRowEligible(tx, caps, "imperative");
    for (let i = 0; i < units.length;) {
      const unit = units[i];
      if (unit.unchanged) { i++; continue; }
      // Safe-subset multi-row insert: consecutive homogeneous creates
      // collapse into chunked INSERTs; after-hooks still run per unit
      // in order, with the record mapped back by client id (or by
      // position only where no per-unit identity is consumed).
      const chunks = planMultiRowChunks(units, i, eligible, resolveMaxParams(caps));
      if (chunks) {
        for (const chunk of chunks) {
          const rows = extractReturnedRows(
            await tx.insertMany(config.table, chunk.map((u: any) => u.data))
          );
          const mapped = mapReturnedRows(chunk, rows);
          for (const chunkUnit of chunk) {
            const record = mapped.get(chunkUnit);
            if (!record) {
              throw new ApiError(500, "WRITE_RESULT_MISSING",
                "Multi-row insert did not return every written record; " +
                "refusing to report success.");
            }
            await effects.persistUnitWrite(ctx, chunkUnit, record, tx);
            chunkUnit.outboxEntry = await effects.persistUnitOutbox(ctx, chunkUnit, record, tx);
            if (chunkUnit.afterHook) await chunkUnit.afterHook(tx, record);
            written.push({ unit: chunkUnit, record });
          }
        }
        i += chunks.reduce((n, chunk) => n + chunk.length, 0);
        continue;
      }
      let record: any;
      if (unit.kind === "create") {
        const result = await insertResult(tx, unit.data);
        record = result.record;
        if (!record) {
          throw new ApiError(500, "WRITE_RESULT_MISSING",
            "Insert did not return the written record; refusing to report success.");
        }
        for (const stmt of await relationStmts(ctx, unit, tx, record.id)) await stmt;
      } else if (unit.kind === "update") {
        if (Object.keys(unit.data).length > 0) {
          const result = await updateResult(tx, unit, unit.data, updatePredicate(ctx, unit, tx));
          if (result.affectedRows === 0 || !result.record) throw casMissError(unit);
          record = result.record;
        } else {
          // Empty-data update: no write, no outbox/audit/event effects.
          unit.noop = !hasRelationData(unit) && !hasMetadataPayload(unit) && !unit.workflow?.matchingTransition?.cascade?.length;
          record = unit.existing;
        }
        for (const stmt of await relationStmts(ctx, unit, tx, unit.id)) await stmt;
        for (const stmt of await cascadeStmts(ctx, unit, tx)) await stmt;
      } else if (unit.kind === "restore") {
        const result = await updateResult(tx, unit, unit.data, updatePredicate(ctx, unit, tx));
        if (result.affectedRows === 0 || !result.record) throw casMissError(unit);
        record = result.record;
      } else {
        // delete (H22): affectedRows decides; 0 is not a success and
        // emits no outbox/audit/event.
        const result = config.softDelete
          ? await updateResult(tx, unit, { [config.softDelete]: stamp(ctx, config.softDelete) }, unit.predicate)
          : await deleteResult(tx, unit);
        if (result.affectedRows === 0) throw casMissError(unit);
        record = unit.existing;
      }
      if (!unit.noop) {
        await effects.persistUnitWrite(ctx, unit, record, tx);
        unit.outboxEntry = await effects.persistUnitOutbox(ctx, unit, record, tx);
      }
      // Transactional posting: after update + relations + cascade +
      // outbox persistence, inside this transaction, before commit.
      // A throw rolls back all of it (and every other unit in the
      // call); post-commit effects never fire for a rolled-back call.
      if (!unit.noop && unit.transactionalAfterTransition) {
        await unit.transactionalAfterTransition(record, tx);
      }
      if (unit.afterHook) await unit.afterHook(tx, record);
      written.push({ unit, record });
      i++;
    }
    return written;
  };

  /**
   * Batch-strategy execution: every unit becomes statements in one
   * driver batch. Returns null when a unit cannot be batched (create
   * whose generated id is needed by relations/outbox but cannot be
   * referenced), so the caller falls back to the imperative path.
   *
   * CAS-bearing units are guarded: one guard statement first in the
   * batch aborts (CHECK violation) and rolls back everything when any
   * predicate no longer matches; the error is then mapped post-rollback
   * to the existing 409 codes without embedding records. Callers route
   * CAS writes to a real transaction, or refuse them, when no guard is
   * configured (see casRoute) — this path never post-checks a committed
   * batch and calls it atomic.
   */
  const executeBatch = async (ctx: any, units: any[], tx: any, hookStmts: any[]) => {
    // Unreachable by routing (transactional units force a real
    // transaction or refuse before prepare); loud, never a silent
    // skip of the posting hook inside a driver batch.
    if (units.some((u) => u.transactionalAfterTransition)) {
      throw new ApiError(500, "TRANSACTIONAL_TRANSITION_UNSUPPORTED",
        "transactionalAfterTransition cannot run inside a driver batch; " +
        "it requires a real interactive transaction. Nothing was written.");
    }
    const stmts: any[] = [...hookStmts];
    // Slot mapping: a per-row unit owns its statement; a multi-row
    // chunk's units share one stmtIndex and are told apart by
    // rowOffset within the chunk (chunkUnits carries the mapping
    // context for returned-row assignment).
    const slots: Array<{
      unit: any; stmtIndex: number; rowOffset?: number;
      chunkUnits?: any[]; outboxEntry?: any;
    }> = [];

    const casUnits = units.filter((u) => isCasUnit(u) &&
      !(u.kind === "update" && Object.keys(u.data ?? {}).length === 0));
    const guard = casUnits.length > 0 ? guardTable() : undefined;
    let guardToken: string | undefined;
    if (guard) {
      guardToken = typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : Math.random().toString(36).slice(2) + Date.now().toString(36);
      stmts.push(tx.guardStatement(guardShape(tx), guardToken, casUnits.map((unit) => ({
        table: config.table, id: unit.id, predicate: casPredicate(ctx, unit, tx),
      }))));
    }

    const caps = assumedCapabilities(tx);
    const eligible = multiRowEligible(tx, caps, "batch");
    for (let i = 0; i < units.length;) {
      const unit = units[i];
      if (unit.unchanged) { i++; continue; }
      // Safe-subset multi-row insert (see multiRowEligible): one
      // statement per chunk instead of one per create. Eligible
      // units have no relations/outbox, so nothing else enlists.
      const chunks = planMultiRowChunks(units, i, eligible, resolveMaxParams(caps));
      if (chunks) {
        for (const chunk of chunks) {
          const stmtIndex = stmts.length;
          stmts.push(tx.insertManyStmt(config.table, chunk.map((u: any) => u.data)));
          for (const [rowOffset, chunkUnit] of chunk.entries()) {
            slots.push({ unit: chunkUnit, stmtIndex, rowOffset, chunkUnits: chunk });
            await effects.persistUnitWrite(
              ctx, chunkUnit, chunkUnit.data, tx, stmts, chunkUnit.data?.id
            );
          }
        }
        i += chunks.reduce((n, chunk) => n + chunk.length, 0);
        continue;
      }
      const needsParentId = unit.kind === "create" &&
        (relationNames().some((n) => Array.isArray(unit.relationsData?.[n])) || effects.shouldOutboxUnit(unit) || hasMetadataPayload(unit));
      const batchParentId = unit.data?.id ?? (needsParentId ? tx.parentIdExpression?.(config.table) : undefined);
      if (needsParentId && batchParentId === undefined) return null;

      let stmtIndex = -1;
      if (unit.kind === "create") {
        stmtIndex = stmts.length;
        stmts.push(tx.insertStmt(config.table, unit.data));
        stmts.push(...await relationStmts(ctx, unit, tx, batchParentId));
      } else if (unit.kind === "update") {
        if (Object.keys(unit.data).length > 0) {
          stmtIndex = stmts.length;
          stmts.push(tx.updateStmt(config.table, unit.id, unit.data, updatePredicate(ctx, unit, tx)));
        } else {
          unit.noop = !hasRelationData(unit) && !hasMetadataPayload(unit) && !unit.workflow?.matchingTransition?.cascade?.length;
        }
        stmts.push(...await relationStmts(ctx, unit, tx, unit.id));
        stmts.push(...await cascadeStmts(ctx, unit, tx));
      } else if (unit.kind === "restore") {
        stmtIndex = stmts.length;
        stmts.push(tx.updateStmt(config.table, unit.id, unit.data, updatePredicate(ctx, unit, tx)));
      } else {
        stmtIndex = stmts.length;
        if (config.softDelete) {
          stmts.push(tx.updateStmt(config.table, unit.id,
            { [config.softDelete]: stamp(ctx, config.softDelete) }, unit.predicate));
        } else {
          stmts.push(tx.deleteStmt(config.table, unit.id, unit.predicate));
        }
      }
      const slot: any = { unit, stmtIndex };
      if (!unit.noop) {
        await effects.persistUnitWrite(
          ctx, unit,
          unit.kind === "create" ? { ...unit.data, id: batchParentId } : unit.existing,
          tx, stmts,
          unit.kind === "create" ? batchParentId : unit.id
        );
        // Outbox sinks may enlist a statement in this batch (or defer to
        // after-commit); entries are created only after every unit
        // prepared successfully.
        slot.outboxEntry = await effects.persistUnitOutbox(
          ctx, unit,
          unit.kind === "create"
            ? { ...unit.data, id: unit.data?.id ?? batchParentId }
            : unit.kind === "update"
              ? { ...unit.existing, ...unit.data, id: unit.id }
              : unit.existing,
          tx, stmts
        );
      }
      slots.push(slot);
      i++;
    }

    if (guard && guardToken && typeof tx.guardCleanupStatement === "function") {
      stmts.push(tx.guardCleanupStatement(guardShape(tx), guardToken));
    }

    let results: any[];
    try {
      results = stmts.length > 0 ? await tx.batch(stmts) : [];
    } catch (error: any) {
      if (guard) {
        // Walk the cause chain: drivers wrap the real message
        // (DrizzleQueryError -> LibsqlError -> SqliteError), so
        // matching only error.message missed the missing-table case
        // on exactly the batch drivers the guard exists for.
        if (errorChainMatches(error, /no such table|doesn't exist|does not exist|undefined table|relation .* does not exist/i)) {
          throw new ApiError(500, "ATOMIC_BATCH_GUARD_TABLE_MISSING",
            `atomicity.writeGuard is configured but the guard table "${guard}" does not exist. ` +
            `Create it with the schema factories or the README DDL. Nothing was written.`);
        }
        // Post-rollback mapping: re-read each CAS predicate to name the
        // conflict with the existing 409 codes, without records.
        for (const unit of casUnits) {
          const ops = tx.getOperators();
          const idCol = ctx.adapter.getColumn(config.table as any, "id");
          const predicate = casPredicate(ctx, unit, tx);
          const condition = predicate ? ops.and(ops.eq(idCol, unit.id), predicate) : ops.eq(idCol, unit.id);
          const stillMatches = await tx.findFirst(config.table, { where: condition });
          if (!stillMatches) throw casMissError(unit);
        }
      }
      throw error;
    }

    const written: Array<{ unit: any; record: any }> = [];
    // Returned-row mapping per multi-row chunk statement, computed
    // once from the chunk's first slot.
    const chunkRecords = new Map<number, Map<any, any>>();
    for (const slot of slots) {
      const { unit } = slot;
      let record: any;
      if (slot.chunkUnits) {
        let mapped = chunkRecords.get(slot.stmtIndex);
        if (!mapped) {
          mapped = mapReturnedRows(
            slot.chunkUnits, extractReturnedRows(results[slot.stmtIndex])
          );
          chunkRecords.set(slot.stmtIndex, mapped);
        }
        // Non-returning dialect (MySQL client ids): the packet
        // carries no rows, so the record is the client-id payload,
        // exactly as the per-row batch path reports it.
        record = mapped.get(unit) ?? unit.data;
      } else if (slot.stmtIndex >= 0) {
        const result = normalizeWriteResult(results[slot.stmtIndex]);
        if (unit.kind === "delete") {
          if (result.affectedRows === 0) throw casMissError(unit);
          record = unit.existing;
        } else if (unit.kind === "create") {
          record = result.record ?? unit.data;
        } else if (result.affectedRows === 0 || !result.record) {
          // With a guard statement the CAS predicate was verified
          // inside this same atomic batch, so a MySQL packet reporting
          // 0 CHANGED rows is a matched-but-unchanged update, not a
          // CAS miss (false 409). Without a guard, 0 stays a miss.
          if (guard && unit.kind !== "create") {
            record = { ...unit.existing, ...unit.data, id: unit.id };
          } else {
            throw casMissError(unit);
          }
        } else {
          record = result.record;
        }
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
  /**
   * D1 loud refusal (P0.6, integrating P0.2 capabilities): D1 batches
   * atomically but has no interactive transaction, so a create whose
   * generated parent id is needed by nested children (or the outbox)
   * cannot be made atomic — the old path forced a "transaction" that
   * D1 cannot honour (BEGIN over separate statements), risking a
   * parent row with no children. Refuse BEFORE prepare, so no hook
   * runs, no naming-series number is consumed and nothing is written.
   * A client-generated id makes the whole create one driver batch.
   */
  const assertD1NestedSupported = (ctx: any, units: any[]) => {
    const caps = assumedCapabilities(ctx.adapter);
    if (caps.driver !== "d1" || caps.interactiveTransaction) return;
    for (const unit of units) {
      if (unit.kind !== "create" || unit.data?.id != null) continue;
      const hasNestedChildren = relationNames().some(
        (n) => Array.isArray(unit.relationsData?.[n]) && unit.relationsData[n].length > 0
      );
      if (!hasNestedChildren && !effects.shouldOutboxUnit(unit) && !hasMetadataPayload(unit)) continue;
      throw new ApiError(500, "D1_NESTED_TRANSACTION_UNSUPPORTED",
        "Nested create without a client-generated id is not supported on D1 " +
        "(the same applies when an outbox entry or payload metadata needs the generated id): " +
        "D1 executes batches atomically but has no interactive transaction, so " +
        "the generated parent id cannot be read back for its children inside " +
        "one atomic unit. Supply a client-generated UUID as `id` in the " +
        "payload (parent and children then run as one D1 batch), split the " +
        "create into separate calls (parent first, then children), or use a " +
        "driver with interactive transactions such as libSQL. " +
        "Nothing was written and no naming-series number was consumed.");
    }
  };

  const needsForcedTransaction = (ctx: any, units: any[]) => {
    if (resolveStrategy(ctx.adapter) !== "batch") return false;
    // CAS writes route to a real transaction when the driver supports
    // one and no guard is configured (throws when neither is available).
    if (casRoute(ctx, units)) return true;
    return units.some((unit) =>
      unit.kind === "create" && unit.data?.id == null &&
      (relationNames().some((n) => Array.isArray(unit.relationsData?.[n])) || effects.shouldOutboxUnit(unit) || hasMetadataPayload(unit)) &&
      !ctx.adapter.parentIdExpression?.(config.table)
    );
  };

  // Any plugin validateWrite may read through its own store (the
  // metadata plugin awaits its seed there). If prepare ran inside
  // the write transaction, a single-connection driver (PGlite)
  // queues that read behind the open transaction and the request
  // deadlocks — for EVERY resource, not only metadata-enabled ones
  // (true-gaps v3). Prepare outside whenever a real transaction
  // will open and such a plugin is installed; batch-routed writes
  // open no transaction and keep batch assembly.
  const hasWriteValidators = (): boolean =>
    [...new Set<any>([
      ...((globalConfig?.plugins as any[] | undefined) ?? []),
      ...(((config as any).plugins as any[] | undefined) ?? []),
    ])].some((plugin) => typeof plugin?.validateWrite === "function");

  const executeWritesInner = async (ctx: any, units: any[], options: any = {}) => {
    const atomicity = options.atomicity ?? "atomic";
    const dryRun = options.dryRun === true;

    if (dryRun) {
      // Prepare only: no writes, no effects, and the transactional
      // posting hook is never called (nor refused on batch drivers —
      // a preview posts nothing).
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
      // Refuse unsupported transactional posting for the whole call
      // before any unit prepares, not after earlier units committed.
      assertTransactionalSupported(ctx, units);
      const written: Array<{ unit: any; record: any }> = [];
      const outcomes: any[] = [];
      for (const unit of units) {
        try {
          assertD1NestedSupported(ctx, [unit]);
          const casForceTx = casRoute(ctx, [unit]);
          // Transactional posting forces a real transaction whatever
          // the strategy/guard routing said. Metadata-enabled writes
          // that will run in a real transaction also prepare outside
          // it: validateWrite reads definitions through the plugin's
          // store, which single-connection drivers cannot serve while
          // the transaction is open. (Batch-routed metadata writes
          // keep batch assembly + enlistment.)
          const metadataPrepareOutside =
            (config.metadata === true || hasWriteValidators()) &&
            (needsForcedTransaction(ctx, [unit]) ||
              resolveStrategy(ctx.adapter) === "transaction");
          const forceTxUnit =
            casForceTx || isTransactionalUnit(unit) || metadataPrepareOutside;
          let unitWritten: Array<{ unit: any; record: any }>;
          if (forceTxUnit) {
            // Batch-strategy CAS / transactional posting routed to a
            // real transaction: prepare
            // OUTSIDE the transaction (prepare reads through the adapter;
            // single-connection drivers cannot serve those reads while a
            // transaction is open), execute imperatively inside it. The
            // CAS predicate makes the prepared write safe.
            const prepContext = createRequestContext(ctx.adapter);
            const stmts: any[] = [];
            try {
              await prepareUnit(ctx, unit, prepContext, stmts, options);
              unitWritten = unit.unchanged ? [] : await runTransaction(ctx.c, async (tx: any) => {
                for (const stmt of stmts) await stmt;
                return executeImperative(ctx, [unit], tx);
              }, true);
            } catch (error) {
              discardAfterCommit(prepContext);
              throw error;
            }
            await flushAfterCommit(prepContext);
          } else {
            unitWritten = await runTransaction(ctx.c, async (tx: any) => {
              const stmts: any[] = [];
              await prepareUnit(ctx, unit, tx, stmts, options);
              if (unit.unchanged) return [];
              const strategy = resolveStrategy(tx);
              if (strategy === "batch") {
                const batched = await executeBatch(ctx, [unit], tx, stmts);
                if (batched) return batched;
              }
              for (const stmt of stmts) await stmt;
              return executeImperative(ctx, [unit], tx);
            }, needsForcedTransaction(ctx, [unit]));
          }
          written.push(...unitWritten);
          outcomes.push({
            unit,
            status: unit.unchanged || unit.noop ? "unchanged" : "written",
            record: unitWritten[0]?.record,
          });
        } catch (error) {
          // A failed partial unit must not block a later sibling
          // with the same unique value: release its seen keys.
          for (const key of unit.constraintKeys ?? []) options.constraintSeen?.delete(key);
          outcomes.push({ unit, status: "error", error: mapConstraintError(error) ?? error });
        }
      }
      await runAfterCommit(ctx, written, options);
      return { written, outcomes };
    }

    // Atomic: one transaction / one driver batch for the whole call.
    // Routing is decided (and refused) BEFORE runTransaction/prepare:
    // transactional posting first (its refusal must precede every
    // hook, naming consumption and the guard route), then D1/CAS.
    // With a beforeAll hook the D1 check is deferred until after it
    // runs (the hook may supply client ids), still before prepare;
    // substituted units are re-checked in both branches below.
    assertTransactionalSupported(ctx, units);
    if (!options.beforeAll) assertD1NestedSupported(ctx, units);
    const casForceTx = casRoute(ctx, units);
    const forceTx = casForceTx || needsForcedTransaction(ctx, units);
    // Transactional units prepare outside and execute imperatively
    // inside one forced real transaction — all units and hooks
    // together — whatever the configured strategy or write-guard.
    const prepareOutsideTx =
      casForceTx ||
      units.some(isTransactionalUnit) ||
      ((config.metadata === true || hasWriteValidators()) &&
        (forceTx || resolveStrategy(ctx.adapter) === "transaction"));
    let written: Array<{ unit: any; record: any }>;
    if (prepareOutsideTx) {
      // Prepare outside the transaction, execute inside it (see partial
      // path). Hook statements collected during prepare run inside the
      // transaction, before the unit writes.
      const prepContext = createRequestContext(ctx.adapter);
      const stmts: any[] = [];
      let effectiveUnits = units;
      try {
        if (options.beforeAll) {
          const substituted = await options.beforeAll(prepContext, stmts, units);
          if (substituted) effectiveUnits = substituted;
        }
        assertTransactionalSupported(ctx, effectiveUnits);
        casRoute(ctx, effectiveUnits);
        assertD1NestedSupported(ctx, effectiveUnits);
        for (const unit of effectiveUnits) {
          await prepareUnit(ctx, unit, prepContext, stmts, options);
        }
        written = await runTransaction(ctx.c, async (tx: any) => {
          for (const stmt of stmts) await stmt;
          const result = await executeImperative(ctx, effectiveUnits, tx);
          if (options.afterAll) await options.afterAll(tx, result);
          return result;
        }, true);
      } catch (error) {
        discardAfterCommit(prepContext);
        throw error;
      }
      await flushAfterCommit(prepContext);
    } else {
      written = await runTransaction(ctx.c, async (tx: any) => {
        const stmts: any[] = [];
        let effectiveUnits = units;
        if (options.beforeAll) {
          const substituted = await options.beforeAll(tx, stmts, units);
          if (substituted) effectiveUnits = substituted;
        }
        // Hook-substituted units re-check atomicity routing before prepare.
        assertTransactionalSupported(ctx, effectiveUnits);
        if (effectiveUnits.some(isTransactionalUnit) &&
            !forceTx && resolveStrategy(tx) !== "transaction") {
          // Only reachable when a beforeAll hook substituted
          // transition units into a call that was not routed to a
          // real transaction: refuse before prepare rather than run
          // posting logic in a batch / non-transactional sequence.
          throw new ApiError(500, "TRANSACTIONAL_TRANSITION_UNSUPPORTED",
            "transactionalAfterTransition requires a real interactive " +
            "transaction; this call was not routed to one. Nothing was written.");
        }
        casRoute(ctx, effectiveUnits);
        assertD1NestedSupported(ctx, effectiveUnits);
        // Prepare every unit before writing any: a policy failure on unit N
        // must not leave units 1..N-1 written (batch atomicity), and no
        // outbox entry is persisted for a call that fails preparation.
        for (const unit of effectiveUnits) {
          await prepareUnit(ctx, unit, tx, stmts, options);
        }
        const strategy = resolveStrategy(tx);
        let result: Array<{ unit: any; record: any }> | null = null;
        if (strategy === "batch" && !forceTx &&
            !effectiveUnits.some(isTransactionalUnit)) {
          result = await executeBatch(ctx, effectiveUnits, tx, stmts);
          if (!result && effectiveUnits.some(isCasUnit) && guardTable()) {
            throw new ApiError(500, "ATOMIC_BATCH_UNSUPPORTED",
              "This write mixes CAS units with creates whose generated ids are " +
              "needed by relations/outbox, which cannot run atomically in one " +
              "driver batch. Supply client-generated ids or split the call. " +
              "Nothing was written.");
          }
        }
        if (!result) {
          // Hook statements collected during prepare run inside the same
          // transaction (they were batch statements on the batch path).
          for (const stmt of stmts) await stmt;
          result = await executeImperative(ctx, effectiveUnits, tx);
        }
        if (options.afterAll) await options.afterAll(tx, result);
        return result;
      }, forceTx);
    }

    await runAfterCommit(ctx, written, options);
    const writtenUnits = new Set(written.map(({ unit }: any) => unit));
    return {
      written,
      outcomes: units.map((unit) => ({
        unit,
        status: unit.unchanged || unit.noop ? "unchanged" : writtenUnits.has(unit) ? "written" : "unchanged",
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

  const executeWrites = async (ctx: any, units: any[], options: any = {}) => {
    try {
      return await executeWritesInner(ctx, units, options);
    } catch (error) {
      // DB unique/FK constraint = race backstop behind the
      // declarative checks; answer the same clean 409/422.
      throw mapConstraintError(error) ?? error;
    }
  };

  return { executeWrites, prepareUnit, effects };
}
