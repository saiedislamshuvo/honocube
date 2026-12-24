/**
 * `createJobsPlugin` — jobs as an ordinary Honocube plugin package.
 *
 * It mounts no routes and binds no UI: job definitions are registered
 * in code, once, the same for every tenant, and enqueueing happens
 * from application code (`jobs.enqueue(...)`) or hooks/outbox
 * consumers. Mounting it in `createApp({ plugins: [...] })` buys the
 * startup checks — duplicate-name rejection at composition and the
 * memory-adapter runtime guard — and nothing else; the returned object
 * is also the enqueue client, usable with or without `createApp`.
 */

import {
  assertStoreChoice,
  PLUGIN_API_VERSION,
  type Plugin,
  type RuntimeKind,
  type RuntimeStateConfig,
} from "@honocube/contracts";
import { createJobs, type CreateJobsOptions, type JobsClient } from "./client.js";

export interface JobsPluginOptions extends CreateJobsOptions {
  /** Declared deployment shape for standalone use; app-level wins. */
  runtime?: RuntimeKind;
  /** State policy for standalone use; app-level wins. */
  state?: RuntimeStateConfig;
}

/** A plugin that is also the jobs client. */
export type JobsPlugin = Plugin & JobsClient;

export function createJobsPlugin(options: JobsPluginOptions): JobsPlugin {
  const { runtime: _runtime, state: _state, ...clientOptions } = options ?? ({} as JobsPluginOptions);
  const client = createJobs(clientOptions);
  const assertAdapter = (runtime?: RuntimeKind, state?: RuntimeStateConfig) =>
    assertStoreChoice({
      concern: "jobs.queue",
      store: options.adapter,
      runtime,
      state,
      guidance:
        "Use createCloudflareQueueAdapter(env.<QUEUE_BINDING>) or your own QueueAdapter " +
        "for shared/durable delivery; the memory adapter is the dev/test choice.",
    });
  if (options.runtime !== undefined || options.state !== undefined) {
    assertAdapter(options.runtime, options.state);
  }
  return {
    ...client,
    name: "jobs",
    version: "0.1.0",
    apiVersion: PLUGIN_API_VERSION,
    // No routes, no kernel seams: nothing to declare. Registration is
    // the startup check (memory-adapter guard) only.
    capabilities: {},
    permissions: [],
    register(ctx) {
      assertAdapter(ctx.runtime ?? options.runtime, ctx.state ?? options.state);
    },
  };
}
