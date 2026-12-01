import {
  evaluateCondition,
  interpolateTemplate,
  getNestedValue,
} from "@honocube/contracts";
import type {
  AutomationRule,
  AutomationActionConfig,
  AutomationActionResult,
  AutomationExecutionResult,
  AutomationEngineOptions,
  AutomationEngine,
  ActionHandler,
  RealtimeEvent,
} from "@honocube/contracts";
import type { AutomationRuleStore, AutomationRunStore } from "./store.js";
import {
  createMemoryAutomationRuleStore,
  createMemoryAutomationRunStore,
} from "./store.js";

export interface AutomationEngineExOptions extends AutomationEngineOptions {
  /** Persistence port for rules (memory by default). */
  ruleStore?: AutomationRuleStore;
  /** Persistence port for execution logs (memory by default). */
  runStore?: AutomationRunStore;
}

/**
 * Creates a low-code workflow automation engine for conditional trigger-condition-action execution.
 */
export function createAutomationEngine(
  options: AutomationEngineExOptions = {}
): AutomationEngine {
  const ruleStore = options.ruleStore ?? createMemoryAutomationRuleStore(options.initialRules ?? []);
  const runStore = options.runStore ?? createMemoryAutomationRunStore(options.maxLogsLimit || 500);
  const actionHandlers = new Map<string, ActionHandler>();
  const maxLogs = options.maxLogsLimit || 500;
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

  // 2. Default Handler: send_notification
  actionHandlers.set("send_notification", async (action, { record, event }) => {
    const titleTemplate = action.options?.title || "Workflow Alert: {{id}}";
    const bodyTemplate = typeof action.value === "string" ? action.value : action.options?.body || "Automated action executed for {{id}}.";
    const severity = action.options?.severity || "info";

    const title = interpolateTemplate(titleTemplate, record);
    const body = interpolateTemplate(bodyTemplate, record);

    if (notificationEngine && notificationEngine.store) {
      notificationEngine.store.add({
        id: `notif_auto_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        title,
        body,
        severity,
        resource: event.resource,
        recordId: record?.id,
        read: false,
        createdAt: Date.now(),
        tenantId: event.tenantId,
      });
    }

    if (eventBus) {
      eventBus.publish({
        type: "notification:received",
        resource: "notifications",
        data: { title, body, severity, recordId: record?.id },
        tenantId: event.tenantId,
      });
    }

    return { sent: true, title, body, severity };
  });

  // 3. Default Handler: webhook_post
  actionHandlers.set("webhook_post", async (action, { record, event }) => {
    const url = action.target;
    if (!url) return { dispatched: false, reason: "No webhook URL provided" };

    const payload = typeof action.value === "object" && action.value !== null
      ? action.value
      : { event: event.type, resource: event.resource, data: record, timestamp: Date.now() };

    const fetchFn = options.fetchFn ?? globalThis.fetch;
    try {
      const res = await fetchFn(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(action.options?.headers || {}),
        },
        body: JSON.stringify(payload),
      });
      const ok = res.status >= 200 && res.status < 300;
      return ok
        ? { dispatched: true, statusCode: res.status, url }
        : { dispatched: false, statusCode: res.status, url };
    } catch (err: any) {
      return { dispatched: false, url, error: err?.message || String(err) };
    }
  });

  // 4. Default Handler: create_record
  actionHandlers.set("create_record", async (action, { record }) => {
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
      const created = await options.recordCreator(targetCollection, initialData);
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

  // Register initial rules (memory store is pre-seeded; custom stores get them here)
  if (options.initialRules && !options.ruleStore) {
    // already seeded by createMemoryAutomationRuleStore
  } else if (options.initialRules) {
    for (const rule of options.initialRules) {
      ruleStore.add(rule);
    }
  }

  const engine: AutomationEngine = {
    addRule(rule) {
      ruleStore.add(rule);
      return rule;
    },

    getRules(resource) {
      const all = ruleStore.list() as AutomationRule[];
      if (resource && resource !== "*") {
        return all.filter((r) => r.resource === "*" || r.resource === resource);
      }
      return all;
    },

    getRule(id) {
      return ruleStore.get(id);
    },

    updateRule(id, updates) {
      const existing = ruleStore.get(id) as AutomationRule | undefined;
      if (!existing) return undefined;
      const updated = { ...existing, ...updates };
      ruleStore.update(id, updated);
      return updated;
    },

    removeRule(id) {
      return ruleStore.delete(id);
    },

    registerActionHandler(type, handler) {
      actionHandlers.set(type, handler);
    },

    getExecutionLogs(limit = 100) {
      return runStore.list(limit) as AutomationExecutionResult[];
    },

    clearExecutionLogs() {
      runStore.clear();
    },

    async processEvent(event) {
      const record = event.data || {};
      const results: AutomationExecutionResult[] = [];

      for (const rule of ruleStore.list() as AutomationRule[]) {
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

        // 3. Tenant match
        if (rule.tenantId && event.tenantId && rule.tenantId !== event.tenantId) {
          continue;
        }

        // 4. Conditions check
        const conditions = rule.conditions || [];
        const matchAll = rule.matchAll !== false; // Default AND
        let conditionsPassed = true;

        if (conditions.length > 0) {
          if (matchAll) {
            conditionsPassed = conditions.every((cond) =>
              evaluateCondition(record, cond, event.meta?.previousData)
            );
          } else {
            conditionsPassed = conditions.some((cond) =>
              evaluateCondition(record, cond, event.meta?.previousData)
            );
          }
        }

        if (!conditionsPassed) {
          continue;
        }

        // 5. Execute Actions
        const actionDetails: AutomationActionResult[] = [];
        let hasFailure = false;

        for (const action of rule.actions) {
          const handler = actionHandlers.get(action.type);
          if (handler) {
            try {
              const res = await handler(action, { event, record, rule });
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
          tenantId: event.tenantId,
        };

        runStore.record(executionLog);

        results.push(executionLog);
      }

      return results;
    },

    testRule(rule, mockPayload) {
      const record = mockPayload?.data || mockPayload || {};
      const conditions = rule.conditions || [];
      const matchAll = rule.matchAll !== false;

      let matched = true;
      if (conditions.length > 0) {
        if (matchAll) {
          matched = conditions.every((cond) =>
            evaluateCondition(record, cond, mockPayload?.previousData)
          );
        } else {
          matched = conditions.some((cond) =>
            evaluateCondition(record, cond, mockPayload?.previousData)
          );
        }
      }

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

  // Auto-subscribe to EventBus if provided
  if (eventBus) {
    eventBus.subscribe("*", (event: RealtimeEvent) => {
      // Don't recurse on internal events
      if (event.resource === "notifications" || event.resource === "automations") return;
      engine.processEvent(event);
    });
  }

  return engine;
}
