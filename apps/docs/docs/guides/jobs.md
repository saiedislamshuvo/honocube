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

:::warning Unreleased main
These docs describe the current `main` branch, which is **not yet
published**. npm `latest` for `@honocube/api` is **2.0.2**, and the
other `@honocube/*` packages and APIs described here are not yet on
npm — install commands will not fetch the code these pages describe
until the next release. To try `main`, clone the monorepo and use
the workspace packages; expect breaking changes before release.
:::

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
  // Runner options live here, once — the consumer below runs with them.
  onDeadLetter: async (result) => {
    await env.JOBS_DLQ.send(result.envelope);
  },
});

export default {
  fetch: app.fetch,
  // Pass the client, not a second options object to drift.
  queue: createCloudflareQueueHandler(jobs),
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

## Schedules (cron)

`defineSchedule({ name, cron, job, payload })` validates a 5-field UTC
cron expression; `runSchedules(jobs, schedules)` enqueues everything
due, each slot idempotent (`schedule:<name>:<slot-ISO>`). Trigger it
from a Cloudflare Cron Trigger `scheduled()` handler or a VPS crontab
line every minute — Honocube runs no scheduler process.
`createMemoryDeadLetterStore()` collects `onDeadLetter` results for an
operator surface; durable dead-letter storage stays with your
transport DLQ or your own callback.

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

## First users: webhooks and email

Webhooks and email are the first opt-in users of jobs. Both plugins
take an explicit `jobs` client; without one their behaviour is
unchanged (webhooks deliver inline after commit with the outbox poll
for retries; email sends inline, or answers 501 without a sender).
Both depend only on the contracts `Jobs` interface, so any
`QueueAdapter` works and there is no dependency cycle. You register
their handlers in your registry/runner like any other job:

```ts
import { createJobs } from "@honocube/jobs";
import { createWebhookPlugin, createWebhookDeliveryJob } from "@honocube/webhooks";
import { createEmailPlugin, createEmailSendJob } from "@honocube/email";

const webhookDelivery = { endpointStore, deliveryStore, outboxStore };
const jobs = createJobs({
  adapter,
  jobs: [
    createWebhookDeliveryJob(webhookDelivery),
    createEmailSendJob({ sender }), // sender: your EmailPort adapter
  ],
});

const plugins = [
  createWebhookPlugin({ ...webhookDelivery, jobs }),
  createEmailPlugin({ store: emailTemplateStore, jobs }),
];
```

Match tenancy on both sides: the jobs are tenant-required and the
tenant is stamped into the envelope at enqueue, so a single-tenant
deployment passes `tenancy: { mode: "single" }` to `createJobs` as
well as to the plugins.

### `webhooks.deliver`

One job per outbox record. The outbox row is still recorded in the
mutation's transaction/batch first; after commit the plugin enqueues
instead of delivering inline (`mode` then governs awaiting the
enqueue, not the delivery). The payload is the outbox record snapshot
— endpoints are matched at delivery time against the endpoint store,
and endpoint secrets never travel in the payload. Idempotency key:
`webhooks.deliver:<outboxId>`. Retry maps exactly from the plugin's
existing knobs: `maxAttempts` total attempts, delay after failed
attempt `n` is `min(1h, retryBackoffMs * 2^(n-1))`, no jitter.

The handler writes the same delivery records and outbox status
transition as inline delivery. Failure mapping: 408/429/5xx and
transport errors (DNS, timeout, reset) are retryable; other 4xx/3xx
answers and blocked outbound URLs (egress policy) are non-retryable
and dead-letter immediately, failing the outbox row. A tenant
mismatch between payload and envelope dead-letters without
delivering. With jobs configured the queue is the single delivery
path: the plugin atomically claims the record (`pending` →
`processing` only, `OutboxStore.claimPending` — required in jobs
mode; custom stores implement it as one conditional update) before
enqueueing, skipping the enqueue when the claim loses, so the
outbox poll never picks a jobs-owned record or races a queue
retry, a record the poll already delivered is never resurrected,
and terminal `failed` rows are never poll-due. If enqueueing itself fails there is deliberately no
inline fallback — the enqueue may have landed, and inline delivery
would double-deliver. The record stays `processing`; run
`recoverStuckWebhookDeliveries({ jobs, outboxStore })` on a schedule
to re-enqueue records stuck there past a lease (default 15 minutes)
under the same idempotency key; its attempt reset is conditional
(`OutboxStore.resetClaim`, exact stuck state only), so recovery
never rewinds a record a queue retry has since claimed. Duplicate queue deliveries claim
their attempt atomically (`OutboxStore.claim`, shipped in the
memory/Drizzle stores) and ack without re-delivering. The
`/webhooks/test` ping stays inline. Delivery remains at-least-once
across attempts: a retry re-delivers to every matching endpoint,
including ones that already succeeded, so receivers should dedupe
on the outbox record id.

### `email.send`

The send route renders the template and enqueues the rendered
snapshot (`to`/`subject`/`html`/`text`), answering
`{ success: true, queued: true, jobId }`. What was rendered at send
time is what gets delivered, even if the template changes before the
job runs — and the rendered content therefore travels through your
queue. Pass `idempotencyKey` in the send body to dedupe where your
transport/runner can. The producer plugin needs no `sender` in jobs
mode; the handler sends through the `EmailPort` you registered it
with. Retry: `maxAttempts`/`retryBackoffMs` on the plugin (defaults
3 / 1000ms, same doubling curve, 1h cap) — email had no retry knobs
before jobs, so they only apply in jobs mode. Failure mapping:
transient sender errors retry; an HTTP-ish 4xx (except 408/429) or an
explicit `retryable: false` dead-letters. An enqueue failure answers
502 — nothing was queued, retry the request — instead of silently
sending inline.

## Testing jobs

The memory adapter takes an injectable clock and scheduler, so delay
and backoff tests never sleep: enqueue, advance the fake clock, assert
the handler ran (or did not). `adapter.drain()` resolves when nothing
is pending, `adapter.pending()` counts scheduled + in-flight, and
`adapter.deadLetters` captures dead-letter outcomes. For Cloudflare,
pass a fake binding object with `send`/`sendBatch` and drive
`createCloudflareQueueHandler` with fake messages — the adapter is
structurally typed, no Workers types needed.
