import {
  evaluateCondition,
  interpolateTemplate,
  getNestedValue,
  guardedFetch,
  validateOutboundUrl,
  OutboundUrlError,
  tenantIdsEqual,
  tenantScopeMatches,
  scopeForEventTenant,
  SYSTEM_TENANT_SCOPE,
  PluginTenantConflictError,
  assertStoreChoice,
} from "@honocube/contracts";
import type {
  AutomationRule,
  AutomationActionResult,
  AutomationExecutionResult,
  AutomationEngineOptions,
  AutomationEngine,
  ActionHandler,
  RealtimeEvent,
} from "@honocube/contracts";
import type { AutomationRuleStore, AutomationRunStore } from "./store.js";

export interface AutomationEngineExOptions extends AutomationEngineOptions {
  /**
   * Persistence ports — required; there is no implicit in-memory
   * default (table-ports pattern, audit precedent). Pass the Drizzle
   * stores from `@honocube/automation/drizzle`, your own port
   * implementations, or the memory factories as an explicit dev/test
   * choice.
   */
  ruleStore: AutomationRuleStore;
  runStore: AutomationRunStore;
}

/**
 * Validates every `webhook_post` target in a rule against the operator
 * egress policy (C3). Runs at rule registration so a blocked URL is
 * refused up front; dispatch re-validates (including DNS) regardless.
 * Action options are rule-author controlled and can never widen the
 * policy — only engine options count.
 */
export function validateAutomationRuleOutbound(
  rule: Pick<AutomationRule, "actions">,
  outbound: AutomationEngineOptions["outbound"]
): void {
  for (const action of rule.actions ?? []) {
    if (action.type === "webhook_post" && action.target) {
      validateOutboundUrl(action.target, outbound);
    }
  }
}

/** Flat conditions + AND/OR groups; both must pass. */
export function automationConditionsPass(
  rule: Pick<AutomationRule, "conditions" | "matchAll" | "conditionGroups" | "conditionGroupsMatchAll">,
  record: any,
  previousData?: any
): boolean {
  const flat = rule.conditions || [];
  if (flat.length > 0) {
    const pass = rule.matchAll !== false
      ? flat.every((c) => evaluateCondition(record, c, previousData))
      : flat.some((c) => evaluateCondition(record, c, previousData));
    if (!pass) return false;
  }
  const groups = (rule.conditionGroups || []).filter((g) => g.conditions?.length);
  if (groups.length === 0) return true;
  const groupPass = groups.map((g) =>
    g.matchAll !== false
      ? g.conditions.every((c) => evaluateCondition(record, c, previousData))
      : g.conditions.some((c) => evaluateCondition(record, c, previousData))
  );
  return rule.conditionGroupsMatchAll !== false
    ? groupPass.every(Boolean)
    : groupPass.some(Boolean);
}

/** Delay validation shared by rule registration and dispatch. */
export function validateAutomationActionDelay(rule: Pick<AutomationRule, "actions">): void {
  for (const action of rule.actions ?? []) {
    if (action.delayMs !== undefined && action.runAt !== undefined) {
      throw new Error("Automation action: pass delayMs or runAt, not both.");
    }
    if (action.delayMs !== undefined && (!Number.isFinite(action.delayMs) || action.delayMs < 0)) {
      throw new Error(`Automation action delayMs must be a finite number >= 0, got ${action.delayMs}.`);
    }
    if (action.runAt !== undefined && !Number.isFinite(Date.parse(action.runAt))) {
      throw new Error(`Automation action runAt is not a valid date/time: ${JSON.stringify(action.runAt)}.`);
    }
  }
}

const isDelayed = (a: { delayMs?: number; runAt?: string }) =>
  (a.delayMs !== undefined && a.delayMs > 0) || a.runAt !== undefined;

/**
 * Creates a low-code workflow automation engine for conditional trigger-condition-action execution.
 */
export function createAutomationEngine(
  options: AutomationEngineExOptions
): AutomationEngine {
  if (!options?.ruleStore || !options?.runStore) {
    throw new Error(
      `createAutomationEngine: ruleStore and runStore are required — there is ` +
        `no implicit in-memory default. Pass the Drizzle stores from ` +
        `"@honocube/automation/drizzle", your own port implementations, ` +
        `or createMemoryAutomationRuleStore() / createMemoryAutomationRunStore() ` +
        `as an explicit dev/test choice.`
    );
  }
  for (const rule of options.initialRules ?? []) {
    validateAutomationRuleOutbound(rule, options.outbound);
    validateAutomationActionDelay(rule);
  }
  const initialRules = (options.initialRules ?? []).map((rule) =>
    !rule.tenantId && options.tenancy?.mode === "single"
      ? { ...rule, tenantId: scopeForEventTenant(undefined, options.tenancy)!.tenantId }
      : rule
  );
  // Fail-fast defaults (P0.6): an explicitly passed memory store is
  // allowed with a warning under workers/node-multi; it is never
  // chosen implicitly.
  assertStoreChoice({
    concern: "automation.rule-store",
    store: options.ruleStore,
    runtime: options.runtime,
    state: options.state,
  });
  assertStoreChoice({
    concern: "automation.run-store",
    store: options.runStore,
    runtime: options.runtime,
    state: options.state,
  });
  const ruleStore = options.ruleStore;
  // Seed initial rules into the provided store (idempotent re-add of
  // the same id/tenant); awaited before dispatch and rule reads.
  const ruleInitialization = Promise.all(
    initialRules.map((rule) => ruleStore.add(rule))
  );
  const runStore = options.runStore;
  // Observe initialization rejections immediately so a supplied failing port
  // cannot become an unhandled rejection before its next awaited operation.
  ruleInitialization.catch(() => undefined);
  const actionHandlers = new Map<string, ActionHandler>();
  const eventBus = options.eventBus;
  const notificationEngine = options.notificationEngine;

  // 1. Default Handler: update_field
  actionHandlers.set("update_field", async (action, { record }) => {
    if (!action.target) return { updated: false, reason: "No target field specified" };
    let finalValue = action.value;
    if (typeof finalValue === "string") {
      finalValue = interpolateTemplate(finalValue, record);
    }
    record[action.target] = finalValue;
    return { field: action.target, value: finalValue };
  });

  // 2. Default Handler: send_notification — per-user through the
  // notifications engine (audience from action options, else the
  // action target names a role, e.g. "admin"). Notifications decide
  // recipients/channels; there is no tenant-wide inbox row to write.
  actionHandlers.set("send_notification", async (action, { record, event }) => {
    const titleTemplate = action.options?.title || "Workflow Alert: {{id}}";
    const bodyTemplate = typeof action.value === "string" ? action.value : action.options?.body || "Automated action executed for {{id}}.";
    const severity = action.options?.severity || "info";

    const title = interpolateTemplate(titleTemplate, record);
    const body = interpolateTemplate(bodyTemplate, record);
    const audience =
      action.options?.audience ??
      (action.options?.recipientId
        ? { type: "user", userId: String(action.options.recipientId) }
        : action.target
          ? { type: "role", role: String(action.target) }
          : undefined);

    if (!notificationEngine?.notify) {
      return {
        sent: false,
        reason:
          "No notification engine configured (pass notificationEngine from @honocube/notifications; send_notification is per-user)",
      };
    }
    if (!audience) {
      return {
        sent: false,
        reason: "send_notification needs an audience (options.audience, options.recipientId, or target = role)",
      };
    }
    const dispatched = await notificationEngine.notify({
      audience,
      title,
      body,
      severity,
      channels: action.options?.channels,
      resource: event.resource,
      recordId: record?.id,
      data: record,
      tenantId: event.tenantId,
    });
    const failed = dispatched.filter((d: any) => d.error);
    return {
      sent: failed.length === 0,
      recipients: dispatched.length,
      ...(failed.length ? { errors: failed.map((d: any) => d.error) } : {}),
      title,
      body,
      severity,
    };
  });

  // 3. Default Handler: webhook_post — through the shared outbound
  // guard (C3): https-only by default, private/reserved destinations
  // denied and never fetched, timeout, re-validated redirects, capped
  // response body (discarded, never returned to the rule author).
  actionHandlers.set("webhook_post", async (action, { record, event }) => {
    const url = action.target;
    if (!url) return { dispatched: false, reason: "No webhook URL provided" };

    const payload = typeof action.value === "object" && action.value !== null
      ? action.value
      : { event: event.type, resource: event.resource, data: record, timestamp: Date.now() };

    const fetchFn = options.fetchFn ?? globalThis.fetch;
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(action.options?.headers || {})) {
      const lower = name.toLowerCase();
      // Transport-owned / signature headers cannot be forged by a rule.
      if (["host", "content-length", "content-type", "connection", "transfer-encoding"].includes(lower)) continue;
      if (lower.startsWith("x-honocube-")) continue;
      headers[name] = String(value);
    }
    headers["content-type"] = "application/json";
    try {
      const { response } = await guardedFetch(
        url,
        { method: "POST", headers, body: JSON.stringify(payload) },
        { ...(options.outbound ?? {}), fetchFn }
      );
      const ok = response.status >= 200 && response.status < 300;
      return ok
        ? { dispatched: true, statusCode: response.status, url }
        : { dispatched: false, statusCode: response.status, url };
    } catch (err: any) {
      return {
        dispatched: false,
        url,
        error: err instanceof OutboundUrlError
          ? `Blocked outbound webhook URL (${err.reason}): ${err.message}`
          : err?.message || String(err),
      };
    }
  });

  // 4. Default Handler: create_record
  actionHandlers.set("create_record", async (action, { record, event, rule }) => {
    const targetCollection = action.target;
    if (!targetCollection) {
      return { created: false, reason: "No target collection specified" };
    }
    const initialData = typeof action.value === "object" && action.value !== null
      ? { ...action.value }
      : {};

    // Interpolate string fields in initialData
    for (const [k, v] of Object.entries(initialData)) {
      if (typeof v === "string") {
        initialData[k] = interpolateTemplate(v, record);
      }
    }

    if (!options.recordCreator) {
      return {
        created: false,
        collection: targetCollection,
        reason: "No record creator configured. Pass createAutomationEngine({ recordCreator }) wired to your resource APIs.",
      };
    }

    try {
      const created = await options.recordCreator(targetCollection, initialData, {
        tenantId: rule.tenantId ?? event.tenantId,
        rule,
      });
      return {
        created: Boolean(created),
        collection: targetCollection,
        data: created ?? initialData,
      };
    } catch (err: any) {
      return {
        created: false,
        collection: targetCollection,
        reason: err?.message || String(err),
      };
    }
  });

  // 5. Default Handler: log_activity
  actionHandlers.set("log_activity", async (action, { record, event, rule }) => {
    const messageTemplate = typeof action.value === "string" ? action.value : `Workflow '${rule.name}' triggered on ${event.resource}`;
    const message = interpolateTemplate(messageTemplate, record);
    return { logged: true, message, timestamp: Date.now() };
  });

  // Register user custom handlers
  if (options.actionHandlers) {
    for (const [type, handler] of Object.entries(options.actionHandlers)) {
      actionHandlers.set(type, handler);
    }
  }

  // Caller-provided initial rules go through the same awaited barrier as
  // processing; in-memory rules are seeded in the factory above.

  const engine: AutomationEngine = {
    addRule(rule, scope) {
      try {
        validateAutomationRuleOutbound(rule, options.outbound);
        validateAutomationActionDelay(rule);
        if (scope && scope.mode !== "system") {
          if (rule.tenantId && !tenantScopeMatches(scope, rule.tenantId)) {
            throw new PluginTenantConflictError(
              "Rule tenant does not match the caller's tenant scope."
            );
          }
          rule = { ...rule, tenantId: scope.tenantId };
        } else if (!rule.tenantId && options.tenancy?.mode === "single") {
          rule = { ...rule, tenantId: scopeForEventTenant(undefined, options.tenancy)!.tenantId };
        }
        if (!rule.id) {
          rule = {
            ...rule,
            id: `auto_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`,
          };
        }
      } catch (error) {
        return Promise.reject(error);
      }
      return ruleInitialization.then(() => ruleStore.add(rule, scope));
    },

    async getRules(resource, scope = SYSTEM_TENANT_SCOPE) {
      await ruleInitialization;
      // Pass the resource through so SQL stores push the predicate down
      // (perf B); "*" means "all rules" here, so it is not passed (the
      // store-level "*" filter would mean wildcard-rules-only in memory).
      const all = (await ruleStore.list(scope, resource && resource !== "*" ? resource : undefined)).filter((r) =>
        tenantScopeMatches(scope, r.tenantId)
      );
      if (resource && resource !== "*") {
        return all.filter((r) => r.resource === "*" || r.resource === resource);
      }
      return all;
    },

    async getRule(id, scope = SYSTEM_TENANT_SCOPE) {
      await ruleInitialization;
      const rule = await ruleStore.get(id, scope);
      return rule && tenantScopeMatches(scope, rule.tenantId) ? rule : undefined;
    },

    async updateRule(id, updates, scope = SYSTEM_TENANT_SCOPE) {
      if (updates.actions) {
        validateAutomationRuleOutbound({ actions: updates.actions }, options.outbound);
        validateAutomationActionDelay({ actions: updates.actions });
      }
      await ruleInitialization;
      // Tenant is never re-stamped by an update (rule theft, C4): the
      // store checks scope + immutability; strip here as well so a
      // non-conforming custom store cannot move the rule.
      const { tenantId: _ignoredTenant, ...rest } = updates;
      const updated = await ruleStore.update(id, rest, scope);
      return updated && tenantScopeMatches(scope, updated.tenantId) ? updated : undefined;
    },

    async removeRule(id, scope = SYSTEM_TENANT_SCOPE) {
      const existing = await engine.getRule(id, scope);
      if (!existing) return false;
      return ruleStore.delete(id, scope);
    },

    registerActionHandler(type, handler) {
      actionHandlers.set(type, handler);
    },

    async getExecutionLogs(limit = 100, scope = SYSTEM_TENANT_SCOPE) {
      const logs = await runStore.list(scope, limit);
      return logs.filter((log) => tenantScopeMatches(scope, log.tenantId));
    },

    clearExecutionLogs(scope = SYSTEM_TENANT_SCOPE) {
      return runStore.clear(scope);
    },

    async processEvent(event) {
      await ruleInitialization;
      const record = event.data || {};
      const results: AutomationExecutionResult[] = [];
      // Single mode maps a tenant-less event to the bucket; multi mode
      // keeps it tenant-less so it matches no tenant rule (C4/H7).
      const effectiveTenantId =
        event.tenantId ??
        (options.tenancy?.mode === "single"
          ? scopeForEventTenant(undefined, options.tenancy)!.tenantId
          : undefined);
      const effectiveEvent = { ...event, tenantId: effectiveTenantId };

      // Dispatch passes the event resource (perf B): SQL stores return
      // only wildcard + matching rules instead of the whole rule table.
      // The enabled/event/tenant checks below are unchanged.
      for (const rule of await ruleStore.list(SYSTEM_TENANT_SCOPE, event.resource)) {
        if (!rule.enabled) continue;

        // 1. Resource match
        if (rule.resource !== "*" && rule.resource !== event.resource) {
          continue;
        }

        // 2. Trigger event match
        if (rule.event !== "*" && rule.event !== event.type) {
          // Special state_change check
          if (rule.event === "state_change") {
            const statusVal = record.status || record.state;
            const prevStatusVal = getNestedValue(event.meta, "previousStatus");
            if (rule.fromState && prevStatusVal !== rule.fromState) continue;
            if (rule.toState && statusVal !== rule.toState) continue;
          } else {
            continue;
          }
        }

        // 3. Tenant match is equality (H7): a global rule never fires
        // for a tenant event; a tenant rule never fires tenant-less.
        if (!tenantIdsEqual(rule.tenantId, effectiveTenantId)) {
          continue;
        }

        // 4. Conditions check (flat + AND/OR groups)
        if (!automationConditionsPass(rule, record, event.meta?.previousData)) {
          continue;
        }

        // 5. Execute Actions
        const actionDetails: AutomationActionResult[] = [];
        let hasFailure = false;

        for (const [actionIndex, action] of rule.actions.entries()) {
          if (isDelayed(action)) {
            // Delayed/scheduled: through jobs when wired; never run
            // immediately pretending the delay was honoured.
            if (!options.jobs) {
              hasFailure = true;
              actionDetails.push({
                action,
                status: "failure",
                error:
                  "Delayed automation action needs a jobs client (pass jobs to createAutomationEngine and register createAutomationActionJob); not run immediately.",
              });
              continue;
            }
            try {
              const enqueued = await options.jobs.enqueue(
                "automation.action",
                {
                  ruleId: rule.id,
                  action: { ...action, delayMs: undefined, runAt: undefined },
                  event: effectiveEvent,
                  record,
                  tenantId: effectiveTenantId,
                },
                {
                  tenantId: effectiveTenantId,
                  delayMs: action.delayMs,
                  runAt: action.runAt,
                  idempotencyKey: `automation:${rule.id}:${event.id}:${actionIndex}`,
                }
              );
              actionDetails.push({
                action,
                status: "success",
                result: { scheduled: true, jobId: enqueued.id, runAt: enqueued.runAt },
              });
            } catch (err: any) {
              hasFailure = true;
              actionDetails.push({ action, status: "failure", error: err?.message || String(err) });
            }
            continue;
          }
          const handler = actionHandlers.get(action.type);
          if (handler) {
            try {
              const res = await handler(action, { event: effectiveEvent, record, rule });
              actionDetails.push({ action, status: "success", result: res });
            } catch (err: any) {
              hasFailure = true;
              actionDetails.push({
                action,
                status: "failure",
                error: err?.message || String(err),
              });
            }
          } else {
            actionDetails.push({
              action,
              status: "failure",
              error: `No handler registered for action type '${action.type}'`,
            });
            hasFailure = true;
          }
        }

        const executionLog: AutomationExecutionResult = {
          id: `exec_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          ruleId: rule.id,
          ruleName: rule.name,
          triggerEvent: event.type,
          resource: event.resource,
          recordId: record.id,
          status: hasFailure ? "failure" : "success",
          timestamp: Date.now(),
          actionsExecuted: actionDetails.filter((a) => a.status === "success").length,
          actionDetails,
          tenantId: effectiveTenantId,
        };

        await runStore.record(executionLog);

        results.push(executionLog);
      }

      return results;
    },

    async executeDelayedAction(payload) {
      await ruleInitialization;
      const { action, event, record } = payload;
      const rule = await ruleStore.get(payload.ruleId, SYSTEM_TENANT_SCOPE);
      if (!rule) {
        return { action, status: "failure", error: `Automation rule "${payload.ruleId}" no longer exists; delayed action skipped.` };
      }
      if (!rule.enabled) {
        return { action, status: "failure", error: `Automation rule "${rule.name}" is disabled; delayed action skipped.` };
      }
      // Tenant equality, fail closed: payload tenant must equal the
      // rule's tenant (single mode: both are the bucket).
      if (!tenantIdsEqual(rule.tenantId, payload.tenantId)) {
        return { action, status: "failure", error: "Delayed action tenant does not match the rule tenant; skipped." };
      }
      const handler = actionHandlers.get(action.type);
      if (!handler) {
        return { action, status: "failure", error: `No handler registered for action type '${action.type}'` };
      }
      try {
        const result = await handler(action, { event, record, rule });
        await runStore.record({
          id: `exec_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          ruleId: rule.id,
          ruleName: rule.name,
          triggerEvent: event.type,
          resource: event.resource,
          recordId: record?.id,
          status: "success",
          timestamp: Date.now(),
          actionsExecuted: 1,
          actionDetails: [{ action, status: "success", result }],
          tenantId: payload.tenantId,
        });
        return { action, status: "success", result };
      } catch (err: any) {
        return { action, status: "failure", error: err?.message || String(err) };
      }
    },

    testRule(rule, mockPayload) {
      const record = mockPayload?.data || mockPayload || {};
      const matched = automationConditionsPass(rule, record, mockPayload?.previousData);

      const actionsToRun = rule.actions.map((a) => {
        let preview = a.value;
        if (typeof a.value === "string") {
          preview = interpolateTemplate(a.value, record);
        }
        return { action: a, preview };
      });

      return { matched, actionsToRun };
    },
  };

  // Event ordering is preserved for subscriptions. Persistent ports are
  // awaited through each engine operation; synchronous caller APIs are not
  // allowed to claim that the event has already completed processing.
  let dispatchQueue = Promise.resolve<unknown>(undefined);

  // Auto-subscribe to EventBus if provided
  if (eventBus) {
    eventBus.subscribe("*", (event: RealtimeEvent) => {
      if (event.resource === "notifications" || event.resource === "automations") return;
      // A poison rule must not stall the queue forever (H7): the chain
      // recovers from a rejected dispatch before the next event.
      dispatchQueue = dispatchQueue
        .catch((err) => console.error("[HonoCube AutomationEngine] Event processing failed:", err))
        .then(() => engine.processEvent(event));
    });
  }

  return engine;
}
