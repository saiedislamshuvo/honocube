# @honocube/jobs

Background jobs for HonoCube — `defineJob` / `enqueue` over a pluggable
`QueueAdapter`. Cloudflare Queues and in-memory reference adapters ship
here; Redis/Kafka/etc. are a short developer-implemented adapter (below).

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Jobs are registered **in code, once, the same for every tenant**. There
is no per-tenant job definition, no admin UI bound to jobs, and no
kernel-owned job table. This is an ordinary package: install it with
any package manager, with or without mounting the plugin.

> **Not yet published:** this package is part of unreleased
> `main`. The install command below will not fetch this code until
> the next release (npm `latest` for `@honocube/api` is **2.0.2**).
> Clone the monorepo and use the workspace package meanwhile.

## Install

```bash
npm install @honocube/jobs
```

## Define and enqueue

```typescript
import { createJobs, defineJob, createMemoryQueueAdapter } from "@honocube/jobs";

const sendWelcome = defineJob<{ userId: string }>(
  "send-welcome-email",
  async (payload, ctx) => {
    // ctx.tenantId is the tenant stamped at enqueue — propagated, never
    // re-derived. Scope every query in here by it.
    await mailer.sendWelcome(ctx.tenantId, payload.userId);
  },
  { retry: { maxAttempts: 5 } }
);

const jobs = createJobs({
  adapter: createMemoryQueueAdapter(), // dev/test; see Cloudflare below
  jobs: [sendWelcome],
});

await jobs.enqueue(sendWelcome, { userId: "u1" }, { tenantId: "acme" });
await jobs.enqueue(sendWelcome, { userId: "u2" }, {
  tenantId: "acme",
  delayMs: 60_000,                    // or runAt: new Date(...)
  idempotencyKey: "welcome:u2",       // dedupe where the transport can
  context: { actorId: "admin-1", requestId: "req-123" },
});
```

Tenancy fails closed: a job requires a tenant by default, enqueueing
without one throws, and an unstamped envelope never runs. System jobs
declare `tenant: "none"`; single-tenant deployments pass
`tenancy: { mode: "single" }` to `createJobs`.

## Cloudflare Queues

```typescript
import {
  createJobs,
  createCloudflareQueueAdapter,
  createCloudflareQueueHandler,
} from "@honocube/jobs";

// Producer (in your Worker / app wiring):
const jobs = createJobs({
  adapter: createCloudflareQueueAdapter(env.JOBS),
  jobs: [sendWelcome],
  // Runner options live here, once — the consumer below runs with them.
  onDeadLetter: async (result) => {
    await env.JOBS_DLQ.send(result.envelope);
  },
});

// Consumer (same Worker): pass the client, not a second options object.
export default {
  fetch: app.fetch,
  queue: createCloudflareQueueHandler(jobs),
};
```

Delivery is **at-least-once** on every transport, Cloudflare included:
there is no built-in dedupe, so an `idempotencyKey` alone does not stop
a duplicate delivery there. Make handlers idempotent (unique
constraints, upserts), and/or pass the runner an `idempotencyStore`
backed by KV/D1/a Durable Object. Delays cap at 24h on Cloudflare
Queues; enqueue further-out work from a cron trigger. The runner acks
dead-lettered jobs, so forward them from `onDeadLetter` if you want a
DLQ — Cloudflare's own DLQ will not see acked messages. Align the
queue's `max_retries` so it does not cut in before a job's
`maxAttempts`.

Runner options (`onDeadLetter`, `onResult`, `idempotencyStore`,
`unknownJob`, `random`) given to `createJobs` reach the consumer:
the in-memory adapter's in-process dispatch is bound automatically,
and `createCloudflareQueueHandler(jobs)` (or dispatching a custom
transport through `jobs.dispatch`/`jobs.runner`) runs with the same
options. Unknown option keys throw instead of silently no-oping,
and tuning set in two places with different values throws rather
than one silently winning (dead-letter/result callbacks compose).

## Retry and dead-letter semantics

- Handler resolves → ack.
- Handler throws → retry with exponential backoff + jitter
  (`retry: { maxAttempts, initialDelayMs, maxDelayMs, backoffMultiplier, jitter }`,
  per definition, overridable per enqueue).
- `throw nonRetryableJobError("record gone")` (or `new JobError(msg, { retryable: false })`)
  → dead-letter immediately.
- Attempts exhausted, unknown job, malformed envelope, or a
  tenant-required job with no tenant stamp → dead-letter (ack +
  `onDeadLetter`), handler not (re-)run.
- Duplicate idempotency key → acked as `duplicate` where dedupe exists
  (in-memory adapter at enqueue; runner with an `idempotencyStore` at
  dispatch).

## Your own transport: Redis / Kafka `QueueAdapter`

A `QueueAdapter` is one `send` (plus optional `sendBatch`); consumption
feeds each message to the runner with the transport's native ack/retry.
BullMQ-flavoured Redis example (your client, your dependency):

```typescript
import { createJobs, createJobRunner, type QueueAdapter } from "@honocube/jobs";
import { Queue, Worker } from "bullmq"; // developer's dependency, not Honocube's

const queue = new Queue("jobs", { connection });

const redisAdapter: QueueAdapter = {
  name: "redis-bullmq",
  async send(envelope, { delayMs }) {
    await queue.add(envelope.name, envelope, {
      delay: delayMs,
      // BullMQ dedupes on jobId while the job exists — scope it like
      // the contract: name + tenant + idempotencyKey.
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
  let outcome;
  await runner.dispatch({
    body: bullJob.data,
    attempts: bullJob.data.attempt,
    ack: () => {},
    retry: async ({ delayMs = 0 }) => {
      await queue.add(bullJob.name, { ...bullJob.data, attempt: bullJob.data.attempt + 1 }, { delay: delayMs });
    },
  }).then((result) => { outcome = result; });
  return outcome;
}, { connection });
```

Kafka is the same shape: `send` produces the envelope JSON to your
topic (key it by tenant for ordering if you need it), the consumer
commits the offset on `ack` and re-produces with `attempt + 1` (or
seeks back) on `retry`. Adapter rules: durably accept or throw, honour
`delayMs` or throw for delays you cannot do, never silently drop.

## First users: webhooks and email (opt-in)

`@honocube/webhooks` and `@honocube/email` can run on jobs. Both
depend only on the contracts `Jobs` interface — no dependency on this
package — and both keep their existing behaviour exactly when no
`jobs` client is configured (webhooks: inline delivery + outbox poll;
email: inline send / 501 without a sender).

```typescript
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

- `webhooks.deliver` — one job per outbox record, tenant stamped,
  idempotency key `webhooks.deliver:<outboxId>`, retry mapped exactly
  from the plugin's `maxAttempts`/`retryBackoffMs`. 408/429/5xx and
  transport errors retry; other 4xx and blocked outbound URLs
  dead-letter. The queue is the single delivery path: records are
  atomically claimed `pending` → `processing` before enqueue
  (enqueue skipped when the claim loses) so the outbox poll never
  races it, enqueue failure never falls back inline (it may have
  landed), and `recoverStuckWebhookDeliveries` re-enqueues stuck
  records after a conditional attempt reset.
- `email.send` — the rendered message snapshot, tenant stamped,
  caller-supplied `idempotencyKey` propagated. Transient sender
  failures retry; permanent ones (4xx except 408/429, explicit
  `retryable: false`) dead-letter. Enqueue failure answers 502.

Match tenancy on both sides: single-tenant deployments pass
`tenancy: { mode: "single" }` to `createJobs` as well as to the
plugins.

## Schedules (cron) + dead-letter visibility

Honocube runs no scheduler process — your platform cron triggers the
enqueue. `defineSchedule` validates a 5-field UTC cron expression;
`runSchedules(jobs, schedules)` enqueues everything due, each slot with
idempotency key `schedule:<name>:<slot-ISO>` so double-fires dedupe
where supported.

```typescript
import { defineSchedule, runSchedules } from "@honocube/jobs";

const schedules = [
  defineSchedule({ name: "nightly-cleanup", cron: "0 3 * * *", job: cleanup, payload: {} }),
];
// Cloudflare: export default { scheduled: () => runSchedules(jobs, schedules) }
// VPS: crontab every minute running a script that calls runSchedules.
```

`createMemoryDeadLetterStore()` collects `onDeadLetter` results for an
operator surface (`list({ tenantId })`, capped, memory-only); durable
dead-letter storage stays with your transport DLQ or your own callback.

## Plugin mounting (optional)

```typescript
import { createJobsPlugin } from "@honocube/jobs";

const jobs = createJobsPlugin({ adapter, jobs: [sendWelcome] });
const app = createApp({ adapter: dbAdapter, plugins: [jobs] });
await jobs.enqueue(sendWelcome, { userId: "u1" }, { tenantId: "acme" });
```

Mounting mounts no routes and no UI; it adds startup checks (including
warning/refusing when the in-memory adapter is used under a declared
`workers`/`node-multi` runtime). Using `createJobs` standalone is
equally supported.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
