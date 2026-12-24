---
title: Background jobs
---

# Background jobs

`@honocube/jobs` runs work outside the request: send the email, index
the record, call the slow API — with retries, delays, scheduling and
tenant context intact. You define jobs in code, enqueue them from
application code (or hooks/outbox consumers), and a queue you already
run carries them: Cloudflare Queues and an in-memory adapter ship in
the package; Redis/Kafka/etc. are a short adapter you implement.

Three rules shape the whole design:

- **Code registration, same for all tenants.** A job is defined once
  with `defineJob` and registered once. There is no per-tenant job
  definition and no admin UI bound to jobs — `@honocube/jobs` is an
  ordinary package, installable with any package manager, mountable as
  a plugin or used standalone.
- **Tenant context propagates and fails closed.** The tenant resolved
  at enqueue travels in the envelope to the handler. A job requires a
  tenant by default: enqueueing without one throws, and an unstamped
  envelope is dead-lettered without running. Nothing falls back to
  "all tenants".
- **Delivery is at-least-once.** On every transport. A handler can run
  more than once for one enqueue, so handlers must be idempotent.
  Idempotency keys dedupe where the transport/runner can; they never
  turn at-least-once into exactly-once.

The kernel owns no job tables and imposes no schema. Transport and
storage belong to your queue.

## Define a job

```ts
import { defineJob } from "@honocube/jobs";

export const sendWelcome = defineJob<{ userId: string }>(
  "send-welcome-email",
  async (payload, ctx) => {
    // ctx.tenantId — the tenant stamped at enqueue. Scope every query
    // in the handler by it; never re-derive tenant from ambient state.
    // ctx.attempt / ctx.maxAttempts, ctx.context.actorId, ctx.jobId
    // are also here.
    await mailer.sendWelcome(ctx.tenantId, payload.userId);
  },
  { retry: { maxAttempts: 5 } }
);
```

Payloads must be JSON-safe plain data (ids, not live records — reload
in the handler). The object form `defineJob({ name, handler, retry, tenant })`
is equivalent; omit `handler` for a producer-only definition shared
with a separate consumer process.

Tenancy per job: `tenant: "required"` (default, fail closed),
`"optional"` (propagate when present), or `"none"` for system jobs
(cleanup, rollups) — enqueueing a `"none"` job *with* a tenant is an
error, so a tenant stamp cannot leak into global-scope work.

## Enqueue

```ts
import { createJobs, createMemoryQueueAdapter } from "@honocube/jobs";

const jobs = createJobs({
  adapter: createMemoryQueueAdapter(), // dev/test — see Cloudflare below
  jobs: [sendWelcome],
});

await jobs.enqueue(sendWelcome, { userId: "u1" }, { tenantId: "acme" });

// Delayed / scheduled, deduped, with caller context:
await jobs.enqueue(sendWelcome, { userId: "u2" }, {
  tenantId: "acme",
  delayMs: 60_000, // or runAt: new Date("2026-12-25T09:00:00Z")
  idempotencyKey: "welcome:u2",
  context: { actorId: "admin-1", requestId: "req-123" },
});

// Batch (every item validated before any is sent):
await jobs.enqueueBatch([
  { job: sendWelcome, payload: { userId: "u3" }, options: { tenantId: "acme" } },
  { job: sendWelcome, payload: { userId: "u4" }, options: { tenantId: "acme" } },
]);
```

Resolve `tenantId` from the caller's request context, never from a
request body or query parameter. `context.tenantId` works too; if both
are given they must agree. Single-tenant deployments opt in once:
`createJobs({ adapter, jobs, tenancy: { mode: "single" } })` stamps the
single-tenant bucket instead of requiring a tenant per enqueue.

An adapter is required — there is no implicit in-memory default. The
memory adapter is the explicit dev/test choice: it dispatches
in-process with the same delay/retry/dead-letter/idempotency semantics,
and jobs are lost on restart.

## Cloudflare Queues

Producer and consumer in the same Worker:

```ts
import {
  createJobs,
  createCloudflareQueueAdapter,
  createCloudflareQueueHandler,
} from "@honocube/jobs";

const jobs = createJobs({
  adapter: createCloudflareQueueAdapter(env.JOBS),
  jobs: [sendWelcome],
});

export default {
  fetch: app.fetch,
  queue: createCloudflareQueueHandler({
    jobs: [sendWelcome],
    onDeadLetter: async (result) => {
      await env.JOBS_DLQ.send(result.envelope);
    },
  }),
};
```

Cloudflare specifics, stated plainly:

- **At-least-once, no built-in dedupe.** An `idempotencyKey` does not
  stop a duplicate delivery here. Make the handler idempotent (unique
  constraints, upserts), and/or pass the handler an `idempotencyStore`
  backed by KV/D1/a Durable Object — claimed keys ack later deliveries
  as duplicates without re-running.
- **Delays cap at 24h** (`delaySeconds`). Enqueueing further out
  throws; schedule those from a cron trigger that enqueues when due.
- **Dead letters are acked** by the runner so they are not redelivered,
  which means Cloudflare's own DLQ does not receive them. Forward from
  `onDeadLetter` (as above) if you want one.
- Align the queue's `max_retries` so it does not cut in before a job's
  `maxAttempts`; the runner owns backoff (`retry({ delaySeconds })`).

## Retry, dead-letter and duplicate semantics

| Outcome | What happens |
|---|---|
| Handler resolves | Ack — `completed` |
| Handler throws | Retry after exponential backoff + jitter, until `maxAttempts` |
| `throw nonRetryableJobError("record gone")` | Dead-letter immediately |
| Attempts exhausted | Dead-letter — `max-attempts` |
| Unknown job / no handler in this process | Dead-letter — `unknown-job` (`unknownJob: "retry"` opts into redelivery during deploy skew, still bounded) |
| Malformed envelope | Dead-letter — `invalid-envelope` |
| Tenant-required job, no tenant stamp | Dead-letter — `tenant-required`, handler not run |
| Idempotency key already claimed/seen | Ack — `duplicate`, handler not run |

Retry policy per definition, overridable per enqueue:
`retry: { maxAttempts: 3, initialDelayMs: 1000, maxDelayMs: 60000, backoffMultiplier: 2, jitter: "full" }`
(`maxAttempts` counts total deliveries; `"none"` disables jitter).
Dead letters go to your `onDeadLetter` callback with the envelope,
reason and error — forward, alert or store them there. Every outcome
is also reported to `onResult` for metrics/logging.

## Your own transport: Redis / Kafka

A `QueueAdapter` is one `send` (plus optional `sendBatch`); consumption
feeds each message to the runner with the transport's native ack/retry
mapped through. Adapter rules: durably accept the envelope or throw,
honour `delayMs` or throw for delays you cannot do, never silently
drop, and dedupe on the idempotency key (scoped to job + tenant) if
your transport can.

Redis via BullMQ (your client, your dependency — Honocube ships none):

```ts
import { createJobs, createJobRunner, type QueueAdapter } from "@honocube/jobs";
import { Queue, Worker } from "bullmq";

const queue = new Queue("jobs", { connection });

const redisAdapter: QueueAdapter = {
  name: "redis-bullmq",
  async send(envelope, { delayMs }) {
    await queue.add(envelope.name, envelope, {
      delay: delayMs,
      jobId: envelope.idempotencyKey
        ? `${envelope.name}:${envelope.tenantId ?? ""}:${envelope.idempotencyKey}`
        : envelope.id,
      attempts: 1, // the runner owns retry/backoff, not BullMQ
    });
    return { id: envelope.id };
  },
};

const jobs = createJobs({ adapter: redisAdapter, jobs: [sendWelcome] });

const runner = createJobRunner({ jobs: [sendWelcome] });
new Worker("jobs", async (bullJob) => {
  await runner.dispatch({
    body: bullJob.data,
    attempts: bullJob.data.attempt,
    ack: () => {},
    retry: async ({ delayMs = 0 }) => {
      await queue.add(
        bullJob.name,
        { ...bullJob.data, attempt: bullJob.data.attempt + 1 },
        { delay: delayMs }
      );
    },
  });
}, { connection });
```

Kafka is the same shape: `send` produces the envelope JSON to your
topic (key by tenant if you need per-tenant ordering), the consumer
commits the offset on `ack` and re-produces with `attempt + 1` — or
seeks back — on `retry`. SQS, PgBoss, NATS: same two callbacks.

## Mounting as a plugin (optional)

```ts
import { createApp } from "@honocube/api";
import { createJobsPlugin } from "@honocube/jobs";

const jobs = createJobsPlugin({ adapter, jobs: [sendWelcome] });
const app = createApp({ adapter: dbAdapter, plugins: [jobs] });
await jobs.enqueue(sendWelcome, { userId: "u1" }, { tenantId: "acme" });
```

Mounting mounts no routes and binds no UI. It adds startup checks —
duplicate job names fail composition, and the in-memory adapter warns
(or refuses, per your state policy) under a declared
`workers`/`node-multi` runtime. Using `createJobs` standalone, without
`createApp`, is equally supported; enqueue from hooks and outbox
consumers the same way.

## Testing jobs

The memory adapter takes an injectable clock and scheduler, so delay
and backoff tests never sleep: enqueue, advance the fake clock, assert
the handler ran (or did not). `adapter.drain()` resolves when nothing
is pending, `adapter.pending()` counts scheduled + in-flight, and
`adapter.deadLetters` captures dead-letter outcomes. For Cloudflare,
pass a fake binding object with `send`/`sendBatch` and drive
`createCloudflareQueueHandler` with fake messages — the adapter is
structurally typed, no Workers types needed.
