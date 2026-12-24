/**
 * Cloudflare Queues reference adapter + consumer handler.
 *
 * Structural typing only — no `@cloudflare/workers-types` dependency.
 * A real Workers queue binding / `MessageBatch` satisfies these shapes,
 * and tests pass a fake binding.
 *
 * Semantics on this transport, stated plainly:
 *
 * - Delivery is **at-least-once**. Cloudflare Queues has no built-in
 *   dedupe: an `idempotencyKey` does not stop a duplicate delivery
 *   here. Make handlers idempotent, and/or give the runner a
 *   `JobIdempotencyStore` backed by KV/D1/a Durable Object.
 * - The runner acks dead-lettered jobs (so they are not redelivered);
 *   Cloudflare's own dead-letter queue therefore does not receive
 *   them. Forward from `onDeadLetter` to a DLQ binding if you want
 *   one. Align the queue's `max_retries` so it does not cut in before
 *   a job's `maxAttempts`.
 * - Delays are whole seconds, max 24h (`delaySeconds`). Enqueueing
 *   further out throws; schedule those with a cron trigger that
 *   enqueues when due. Retry backoff beyond 24h is clamped.
 */

import {
  JobDefinitionError,
  type JobDispatchResult,
  type QueueAdapter,
  type QueueSendBatchEntry,
  type QueueSendResult,
} from "@honocube/contracts";
import {
  assertKnownOptions,
  createJobRunner,
  type JobRunner,
  type JobRunnerOptions,
} from "./runner.js";

/** Structural view of a Workers queue producer binding. */
export interface CloudflareQueueBinding {
  send(
    body: unknown,
    options?: { delaySeconds?: number; contentType?: string }
  ): Promise<void>;
  sendBatch(
    messages: Iterable<{
      body: unknown;
      delaySeconds?: number;
      contentType?: string;
    }>
  ): Promise<void>;
}

/** Structural view of one consumed Cloudflare Queues message. */
export interface CloudflareQueueMessage {
  readonly body: unknown;
  /** Transport attempt count, 1-based. */
  readonly attempts: number;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}

/** Structural view of a consumed Cloudflare Queues batch. */
export interface CloudflareQueueBatch {
  readonly queue: string;
  readonly messages: readonly CloudflareQueueMessage[];
}

/** Cloudflare Queues caps `delaySeconds` at 24 hours. */
export const CLOUDFLARE_QUEUE_MAX_DELAY_SECONDS = 86_400;
/** Cloudflare Queues caps one `sendBatch` call at 100 messages. */
export const CLOUDFLARE_QUEUE_MAX_BATCH = 100;

function delaySecondsFor(delayMs: number, context: string): number {
  const seconds = Math.ceil(Math.max(0, delayMs) / 1000);
  if (seconds > CLOUDFLARE_QUEUE_MAX_DELAY_SECONDS) {
    throw new JobDefinitionError(
      `${context}: Cloudflare Queues delays cap at 24h (delaySeconds <= ${CLOUDFLARE_QUEUE_MAX_DELAY_SECONDS}); ` +
        `got ${seconds}s. Enqueue closer to the due time (e.g. from a cron trigger).`
    );
  }
  return seconds;
}

export interface CloudflareQueueAdapterOptions {
  /** Message content type. Default `"json"` (envelopes are JSON-safe). */
  contentType?: string;
}

export function createCloudflareQueueAdapter(
  queue: CloudflareQueueBinding,
  options: CloudflareQueueAdapterOptions = {}
): QueueAdapter {
  assertKnownOptions("createCloudflareQueueAdapter", options, ["contentType"]);
  if (!queue || typeof queue.send !== "function") {
    throw new Error(
      "createCloudflareQueueAdapter: a queue binding with send() is required (env.<QUEUE_BINDING>)."
    );
  }
  const contentType = options.contentType ?? "json";
  return {
    name: "cloudflare-queues",

    async send(envelope, { delayMs }): Promise<QueueSendResult> {
      const delaySeconds = delaySecondsFor(delayMs, `Job "${envelope.name}"`);
      await queue.send(envelope, {
        contentType,
        ...(delaySeconds > 0 ? { delaySeconds } : {}),
      });
      return { id: envelope.id };
    },

    async sendBatch(entries: readonly QueueSendBatchEntry[]): Promise<QueueSendResult[]> {
      // Validate every delay before sending any chunk.
      const messages = entries.map(({ envelope, delayMs }) => {
        const delaySeconds = delaySecondsFor(delayMs, `Job "${envelope.name}"`);
        return {
          body: envelope,
          contentType,
          ...(delaySeconds > 0 ? { delaySeconds } : {}),
        };
      });
      for (let start = 0; start < messages.length; start += CLOUDFLARE_QUEUE_MAX_BATCH) {
        await queue.sendBatch(messages.slice(start, start + CLOUDFLARE_QUEUE_MAX_BATCH));
      }
      return entries.map(({ envelope }) => ({ id: envelope.id }));
    },
  };
}

/**
 * Builds the Workers `queue` consumer handler. Pass the `createJobs`
 * client so the runner options configured there (`onDeadLetter`,
 * `idempotencyStore`, `unknownJob`, …) are the ones the consumer
 * actually runs with — one wiring point, no second options object
 * to drift:
 *
 * ```ts
 * const jobs = createJobs({
 *   adapter: createCloudflareQueueAdapter(env.JOBS),
 *   jobs: [sendWelcome],
 *   onDeadLetter: async (result) => { await env.JOBS_DLQ.send(result.envelope); },
 * });
 * export default {
 *   fetch: app.fetch,
 *   queue: createCloudflareQueueHandler(jobs),
 * };
 * ```
 *
 * A plain `JobRunnerOptions` object is still accepted for a
 * consumer-only process that never enqueues.
 *
 * Each message is acked/retried individually from its dispatch
 * outcome; one poison message never fails the batch. The returned
 * outcomes are for logging/tests — Workers ignores the return value.
 */
export function createCloudflareQueueHandler(
  options: JobRunnerOptions | { runner: JobRunner }
): (
  batch: CloudflareQueueBatch,
  env?: unknown,
  ctx?: unknown
) => Promise<JobDispatchResult[]> {
  const runner =
    options && typeof options === "object" && "runner" in options && options.runner
      ? options.runner
      : createJobRunner(options as JobRunnerOptions);
  return (batch) =>
    runner.dispatchBatch(
      batch.messages.map((message) => ({
        body: message.body,
        attempts: message.attempts,
        ack: () => message.ack(),
        retry: ({ delayMs = 0 }: { delayMs?: number } = {}) => {
          const delaySeconds = Math.min(
            CLOUDFLARE_QUEUE_MAX_DELAY_SECONDS,
            Math.ceil(Math.max(0, delayMs) / 1000)
          );
          message.retry(delaySeconds > 0 ? { delaySeconds } : undefined);
        },
      }))
    );
}
