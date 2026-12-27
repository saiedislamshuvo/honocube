# @honocube/email

Transactional email templates and rendering for HonoCube — port-first.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

Peer dependencies (your copy runs): `drizzle-orm` `>=0.45.0`.

> **Not yet published:** this package is part of unreleased
> `main`. The install command below will not fetch this code until
> the next release (npm `latest` for `@honocube/api` is **2.0.2**).
> Clone the monorepo and use the workspace package meanwhile.

## Install

```bash
npm install @honocube/email
```

## Usage

```typescript
import { createEmailPlugin } from "@honocube/email";
import { createDrizzleEmailTemplateStore } from "@honocube/email/drizzle";
import { declareEmailTemplateTable } from "@honocube/email/schema/postgres";

const app = createApp({
  adapter,
  plugins: [
    createEmailPlugin({
      // A store is required — there is no implicit default. Memory
      // (createMemoryEmailTemplateStore) is an explicit dev/test choice.
      store: createDrizzleEmailTemplateStore({ db, table: declareEmailTemplateTable() }),
      authorize: (c, ctx) => !!ctx?.user?.isAdmin,
      // sender: your EmailPort adapter (Resend/SES/…) for the send route.
    }),
  ],
});
```

## Notes

- Templates are tenant-scoped; single-tenant deployments opt in with `tenancy: { mode: "single" }`.
- Sending is a port — no vendor SDK is bundled; without a `sender` the send route is unavailable rather than simulated.
- Table: copy the per-dialect gist (Drizzle definition + SQL, side by side) from the [feature-tables guide](https://honocube.com/docs/guides/feature-tables) into your schema/migration — Honocube never creates it. The `declareEmailTemplateTable` factory from `@honocube/email/schema/<dialect>` declares the same table in code; an existing table with different property names works via `columns: { tenantId: "orgId" }`. JSON fields are native `jsonb`/`json` on PostgreSQL/MySQL, JSON text on SQLite/D1; `created_at`/`updated_at` are epoch milliseconds (`bigint` on PostgreSQL/MySQL).
- `layout_id` is an external reference to an operator-owned layout — there is no layouts table and the id is never validated; resolve it in your render path or pass `defaultLayout`. There is no sent-email log table.

## Background sending with jobs (opt-in)

Pass a jobs client as `jobs` and the send route enqueues instead of
sending inline: it renders the template, enqueues one `email.send`
job carrying the rendered snapshot (tenant stamped; pass
`idempotencyKey` in the send body to dedupe where your transport
can), and answers `{ success, queued, jobId }`. The queue owns
retry/backoff/dead-lettering (`maxAttempts`/`retryBackoffMs`, same
doubling curve as webhooks). Register the handler in your runner —
the producer plugin then needs no `sender` of its own:

```typescript
import { createJobs } from "@honocube/jobs";
import { createEmailPlugin, createEmailSendJob } from "@honocube/email";

const jobs = createJobs({
  adapter, // your QueueAdapter (Cloudflare Queues, memory, Redis…)
  jobs: [createEmailSendJob({ sender })], // sender: your EmailPort
});
const plugin = createEmailPlugin({ store, jobs });
```

Match tenancy on both sides (single-tenant: `tenancy: { mode:
"single" }` on `createJobs` too). Without `jobs`, behaviour is
unchanged: inline send, or 501 without a `sender`. With `jobs`, an
enqueue failure answers 502 (nothing queued; retry the request)
rather than silently sending inline. The rendered content travels
through your queue, and delivery is at-least-once — a retry after a
lost ack can send twice.

## Notification email channel

`@honocube/notifications` decides who gets alerted; this package
renders and sends the email. Connect them with
`createNotificationEmailChannel` and pass it as the notifications
plugin's `emailChannel`:

```typescript
import { createNotificationEmailChannel } from "@honocube/email";

const emailChannel = createNotificationEmailChannel({
  store,   // for rules naming an emailTemplateId (tenant-scoped)
  sender,  // your EmailPort adapter — or pass `jobs` to enqueue
});
```

A rule channel `{ type: "email", emailTemplateId: "order-alert" }`
renders that template with the event data plus `title`/`body`/
`severity` tokens; without a template id, the notification title
and body are sent as-is. A recipient without an email address, or
another tenant's template, fails loud on that dispatch — nothing
is silently dropped or sent.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
