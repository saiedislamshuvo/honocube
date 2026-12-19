# Workflows & State Machines

Documents like invoices and orders move through strict state progressions:
an invoice should not jump from `draft` to `paid` without approval.
Honocube's workflow config declares the machine; transitions execute only
through the named-action endpoint, never by patching the status field.

## Defining a workflow

```typescript
export const invoicesResource = defineResource({
  name: "invoices",
  table: invoicesTable,
  validator: invoiceValidator,
  // Transition routes are opt-in and mount only with a workflow configured.
  methods: ["list", "detail", "create", "update", "delete", "transition", "batch-transition"],
  workflow: {
    field: "status",        // column storing the state (default "status")
    initial: "draft",       // forced on create, whatever the payload says
    states: {
      draft: { editable: true },
      submitted: { editable: false },
      approved: { editable: false },
      rejected: { editable: true },
    },
    actions: {
      submit: { from: "draft", to: "submitted" },
      approve: { from: "submitted", to: "approved", roles: ["manager", "finance"] },
      "force-approve": { from: ["draft", "submitted"], to: "approved", roles: ["admin"] },
      reject: { from: "submitted", to: "rejected", requireReason: true },
    },
    hooks: {
      afterTransition: async ({ from, to, action, reason }, record) => {
        console.log(`Invoice #${record.id}: ${action} ${from} -> ${to}`);
      },
    },
  },
});
```

The legacy array shape still works — `transitions: [{ from, to, action?, roles, guard, fields, requireChildren, cascade, requireReason }]` —
and an unnamed legacy transition is addressable by its target state name.
Prefer `actions`: the name is the identity, so `approve` and
`force-approve` can target the same state with different roles/guards.

## Executing a transition

```http
POST /invoices/42/transition
{ "action": "approve", "reason": "checked", "expectedState": "submitted" }
```

- Only `action`, `reason`, `expectedState`, `expectedVersion` are accepted —
  field edits belong to `PATCH`, and `PATCH` (like batch-update and import)
  **rejects direct status writes** with `403 WORKFLOW_STATUS_FORBIDDEN`.
- Per-action `roles`, `permission`, `guard`, `requireChildren`, auto
  `fields`, cascades and before/after hooks all run in the shared write
  pipeline. `requireReason: true` actions answer
  `400 WORKFLOW_REASON_REQUIRED` without a reason.
- Unknown actions answer `400 UNKNOWN_WORKFLOW_ACTION`; an action that is
  not valid from the current state answers `409 INVALID_TRANSITION`.
- The write is a compare-and-swap on the current state (plus `version`
  when `versionControl` is configured): if the state changed concurrently,
  or `expectedState` does not match, the answer is
  `409 WORKFLOW_STATE_CHANGED` and nothing is written.
- Audit, outbox and realtime emit the `transition` action with
  `from`/`to`/`action`/`reason` metadata.

`POST /invoices/batch-transition { "ids": [...], "action": "submit" }`
applies one action atomically to many records: every record is evaluated
before any write, so one ineligible record fails the whole batch.

## Transactional posting

`workflow.hooks.transactionalAfterTransition(transition, record, c, tx, appContext)`
runs inside the real interactive transaction — after the transition
update, relation sync, cascade and outbox persistence, before
commit. Write posting rows through `tx` and throw to roll back
everything (status/version, cascade, posting rows, outbox); no
audit/event/`afterTransition` effect fires for a rolled-back call.
Batch-transition shares one transaction across all units and hooks.
`afterTransition` remains the post-commit, non-transactional hook.

Batch-only drivers (Cloudflare D1, neon-http, sqlite-proxy) and
synchronous drivers (better-sqlite3, bun-sqlite, sql-js) cannot host
this hook: transitions on a resource configuring it are refused
before prepare with `500 TRANSACTIONAL_TRANSITION_UNSUPPORTED`.
Honocube does not pretend transactional posting works on D1 — the
write-guard table cannot run imperative posting logic, and a
statement-enlistment variant is a design discussion, not built. Use
libSQL, PostgreSQL or MySQL for posting resources.

## Discovering allowed actions

When `"transition"` is opted in, the detail response carries
server-computed `allowedActions` for the current caller and record
(from-state, roles, permission and guard already evaluated), so frontends
render transition buttons from server truth instead of duplicating the
machine:

```json
{ "success": true, "data": { "id": 42, "status": "submitted", "allowedActions": ["approve", "reject"] } }
```

## Locked documents

States that are not `editable` reject field edits (except any
`allowFields` whitelist) and deletes with `403 WORKFLOW_LOCKED`.
Transitions out of a locked state still work — that is what they are for.
