/**
 * Delayed/scheduled automation actions on background jobs.
 *
 * A rule action with `delayMs`/`runAt` is enqueued by the engine as
 * an `automation.action` job (idempotency key
 * `automation:<ruleId>:<eventId>:<actionIndex>`); this handler runs
 * it when due, re-checking the rule still exists, is enabled, and
 * belongs to the payload tenant. Wiring is contracts-only
 * (`defineJob`/`Jobs`), never `@honocube/jobs` — any QueueAdapter
 * transport works, same as email/webhooks/currency jobs.
 *
 * ```ts
 * const engine = createAutomationEngine({ ruleStore, runStore, jobs });
 * const jobs = createJobs({
 *   adapter,
 *   jobs: [createAutomationActionJob({ engine })],
 * });
 * ```
 * (Create the jobs client first with a registry you add the job to,
 * or pass the same client to both — see README.)
 */

import {
  defineJob,
  nonRetryableJobError,
  type AutomationDelayedActionPayload,
  type AutomationEngine,
  type JobDefinition,
  type JobRetryPolicy,
} from "@honocube/contracts";

/** Job name for delayed automation actions. Stable wire name. */
export const AUTOMATION_ACTION_JOB_NAME = "automation.action";

export interface AutomationActionJobOptions {
  engine: Pick<AutomationEngine, "executeDelayedAction">;
  maxAttempts?: number;
  retryBackoffMs?: number;
}

function retryPolicy(options?: {
  maxAttempts?: number;
  retryBackoffMs?: number;
}): JobRetryPolicy {
  return {
    maxAttempts: options?.maxAttempts ?? 3,
    initialDelayMs: options?.retryBackoffMs ?? 60_000,
    maxDelayMs: 3_600_000,
    backoffMultiplier: 2,
    jitter: "none",
  };
}

/** Producer-side definition (no handler) for enqueueing. */
export function automationActionJobDefinition(options?: {
  maxAttempts?: number;
  retryBackoffMs?: number;
}): JobDefinition<AutomationDelayedActionPayload, typeof AUTOMATION_ACTION_JOB_NAME> {
  return defineJob({
    name: AUTOMATION_ACTION_JOB_NAME,
    description: "Run one delayed/scheduled automation action.",
    // Tenant is stamped from the triggering event; single-tenant
    // deployments stamp the bucket. Optional here because the
    // engine already enforced rule/event tenant equality before
    // enqueue, and executeDelayedAction re-checks it fail-closed.
    tenant: "optional",
    retry: retryPolicy(options),
  });
}

export function createAutomationActionJob(
  options: AutomationActionJobOptions
): JobDefinition<AutomationDelayedActionPayload, typeof AUTOMATION_ACTION_JOB_NAME> {
  if (!options?.engine?.executeDelayedAction) {
    throw new Error(
      "createAutomationActionJob: engine with executeDelayedAction is required."
    );
  }
  return defineJob({
    ...automationActionJobDefinition(options),
    handler: async (payload) => {
      const result = await options.engine.executeDelayedAction(payload);
      if (result.status === "failure") {
        // Rule gone/disabled/tenant mismatch will not heal on retry;
        // handler errors may. The engine distinguishes by message
        // prefix only for the skip cases.
        const skipped = /skipped|no longer exists/.test(result.error ?? "");
        if (skipped) {
          throw nonRetryableJobError(result.error ?? "Delayed action skipped.");
        }
        throw new Error(result.error ?? "Delayed automation action failed.");
      }
    },
  });
}
