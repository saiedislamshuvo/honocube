import { describe, it, expect } from "vitest";
import { z } from "zod";
import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { createApp } from "../../src/config/factory.js";
import { createDrizzleAdapter } from "../../src/data/drizzle.js";
import { createTestDb, posts, comments } from "../fixtures/db.js";
import { createImportPlugin, defineImport } from "../../../import/src/index.js";

/**
 * Transactional posting seam: workflow.hooks.transactionalAfterTransition
 * runs inside the real interactive transaction, after the transition
 * update + relations + cascade + outbox persistence, before commit.
 * Throwing rolls back everything; afterTransition stays post-commit.
 * Batch-only (D1/neon-http) and synchronous drivers refuse before
 * prepare — no pretend transactional posting on batch drivers.
 */

const ledger = sqliteTable("ledger", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  postId: integer("post_id").notNull(),
  note: text("note"),
  amount: integer("amount"),
});
const outboxRows = sqliteTable("outbox_rows", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  postId: integer("post_id"),
  event: text("event"),
});

const json = (body: any) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

async function setup(opts: any = {}) {
  const { adapter, client, db } = await createTestDb();
  await client.execute(
    "CREATE TABLE ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL, note TEXT, amount INTEGER)"
  );
  await client.execute(
    "CREATE TABLE outbox_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER, event TEXT)"
  );
  const auditEntries: any[] = [];
  const events: any[] = [];
  const app = createApp({
    adapter: opts.caps ? capsLike(adapter, opts.caps, opts.onTransaction) : adapter,
    ...(opts.app ?? {}),
    getContext: async () => ({ user: { id: 7 }, tenantId: "tenant-1" }),
    onEvent: (e: any) => events.push(e),
    // Outbox sink that persists through the tx it is handed, like a
    // real enlisting sink: its row must roll back with the transition.
    outbox: {
      sink: async (entry: any, tx: any) => {
        await tx.insert(outboxRows, { postId: Number(entry.recordId), event: entry.event });
      },
    },
    plugins: [
      ...(opts.plugins ?? []),
      {
        name: "capture", apiVersion: 1, capabilities: { auditSink: true },
        register() {}, auditSink: (e: any) => auditEntries.push(e),
      },
    ],
  } as any);
  const resource = app.defineResource({
    public: true,
    name: "posts",
    table: posts,
    validator: z.object({
      id: z.number().optional(),
      title: z.string().optional(),
      status: z.string().optional(),
      price: z.number().optional(),
    }),
    versionControl: true,
    namingSeries: { field: "slug", pattern: "INV-{#####}" },
    outbox: true,
    audit: true,
    methods: ["list", "detail", "create", "transition", "batch-transition", "import"],
    relations: {
      many: [{
        name: "items", table: comments, foreignKey: "postId", referenceKey: "id",
        schema: z.object({ author: z.string(), content: z.string() }),
      }],
    },
    workflow: {
      field: "status",
      initial: "draft",
      states: { draft: { editable: true }, submitted: { editable: false } },
      actions: {
        submit: {
          from: "draft", to: "submitted",
          cascade: [{ relation: "items", set: { author: "STAMPED" } }],
        },
      },
      hooks: opts.hooks ?? {},
    },
  } as any);
  const seed = async (title = "PO", price = 10) => {
    const post: any = await adapter.insert(posts, { title, status: "draft", price, version: 1 });
    const item: any = await adapter.insert(comments, {
      postId: post.id, author: "Alice", content: "line",
    });
    return { post, item };
  };
  const readPost = (id: number) =>
    adapter.findFirst(posts, { where: (c: any, { eq }: any) => eq(c.id, id) }) as Promise<any>;
  return { adapter, client, db, resource, seed, readPost, auditEntries, events };
}

/** Adapter presenting the given capabilities over the libSQL test db. */
function capsLike(adapter: any, caps: any, onTransaction?: () => void) {
  return new Proxy(adapter, {
    get(t: any, p: string) {
      if (p === "capabilities") return () => ({ ...t.capabilities(), ...caps });
      if (p === "transaction" && onTransaction) {
        return async () => { onTransaction(); throw new Error("transaction() must not be called"); };
      }
      const v = t[p];
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

describe("transactionalAfterTransition (posting seam)", () => {
  it("hook inserts a ledger row then throws: status/version, cascade, ledger, outbox roll back; no audit/event/afterTransition", async () => {
    const order: string[] = [];
    const { adapter, resource, seed, readPost, auditEntries, events } = await setup({
      hooks: {
        transactionalAfterTransition: async (_t: any, record: any, _c: any, tx: any) => {
          order.push("transactional");
          await tx.insert(ledger, { postId: record.id, note: "posting", amount: record.price });
          throw new Error("posting failed");
        },
        afterTransition: async () => { order.push("after"); },
      },
    });
    const { post, item } = await seed();

    const res = await resource.request(`/${post.id}/transition`, json({ action: "submit", reason: "go" }));
    expect(res.status).toBe(500);

    const after = await readPost(post.id);
    expect(after.status).toBe("draft");
    expect(after.version).toBe(1);
    const child: any = await adapter.findFirst(comments, {
      where: (c: any, { eq }: any) => eq(c.id, item.id),
    });
    expect(child.author).toBe("Alice"); // cascade rolled back
    expect(await adapter.findMany(ledger, {})).toHaveLength(0);
    expect(await adapter.findMany(outboxRows, {})).toHaveLength(0);
    expect(auditEntries).toHaveLength(0);
    expect(events).toHaveLength(0);
    expect(order).toEqual(["transactional"]); // afterTransition never fired
  });

  it("success: hook reads updated record + cascaded children via tx, posts rows, commits; afterTransition still post-commit", async () => {
    const seen: any = {};
    const order: string[] = [];
    const adapterRef: any = {};
    const { adapter, resource, seed, readPost, auditEntries, events } = await setup({
      hooks: {
        transactionalAfterTransition: async (t: any, record: any, c: any, tx: any, appContext: any) => {
          order.push("transactional");
          seen.transition = t;
          seen.record = { status: record.status, version: record.version };
          seen.actor = appContext.user.id;
          seen.tenant = appContext.tenantId;
          seen.hasContext = Boolean(c);
          // Children as cascaded in this transaction, read via tx.
          const children = await tx.findMany(comments, {
            where: (cols: any, { eq }: any) => eq(cols.postId, record.id),
          });
          seen.childAuthors = children.map((ch: any) => ch.author);
          const current = await tx.findFirst(posts, {
            where: (cols: any, { eq }: any) => eq(cols.id, record.id),
          });
          seen.txStatus = current.status;
          await tx.insert(ledger, {
            postId: record.id, note: `${t.action}:${children.length}`, amount: record.price,
          });
        },
        afterTransition: async (_t: any, record: any) => {
          order.push("after");
          // Post-commit: the posting row is visible through the outer adapter.
          seen.afterLedger = (await adapterRef.current.findMany(ledger, {})).length;
          seen.afterRecordStatus = record.status;
        },
      },
    });
    adapterRef.current = adapter;
    const { post } = await seed("PO", 42);

    const res = await resource.request(`/${post.id}/transition`, json({ action: "submit", reason: "go" }));
    expect(res.status).toBe(200);

    expect(seen.transition).toEqual({ from: "draft", to: "submitted", action: "submit", reason: "go" });
    expect(seen.record).toEqual({ status: "submitted", version: 2 });
    expect(seen.txStatus).toBe("submitted");
    expect(seen.childAuthors).toEqual(["STAMPED"]);
    expect(seen.actor).toBe(7);
    expect(seen.tenant).toBe("tenant-1");
    expect(seen.hasContext).toBe(true);
    expect(order).toEqual(["transactional", "after"]);
    expect(seen.afterLedger).toBe(1);
    expect(seen.afterRecordStatus).toBe("submitted");

    const after = await readPost(post.id);
    expect(after.status).toBe("submitted");
    expect(after.version).toBe(2);
    const rows: any[] = await adapter.findMany(ledger, {});
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ postId: post.id, note: "submit:1", amount: 42 });
    expect(await adapter.findMany(outboxRows, {})).toHaveLength(1);
    expect(auditEntries.map((e) => e.action)).toContain("transition");
    expect(events.map((e) => e.type)).toContain("transition");
  });

  it("batch-transition: second hook fails, both records and all posting rows roll back", async () => {
    let afterCalls = 0;
    const { adapter, resource, seed, readPost } = await setup({
      hooks: {
        transactionalAfterTransition: async (_t: any, record: any, _c: any, tx: any) => {
          await tx.insert(ledger, { postId: record.id, note: "posting", amount: 1 });
          if (record.title === "bad") throw new Error("second posting failed");
        },
        afterTransition: async () => { afterCalls++; },
      },
    });
    const a = await seed("good");
    const b = await seed("bad");

    const res = await resource.request("/batch-transition", json({ ids: [a.post.id, b.post.id], action: "submit" }));
    expect(res.status).toBe(500);

    for (const { post } of [a, b]) {
      const after = await readPost(post.id);
      expect(after.status).toBe("draft");
      expect(after.version).toBe(1);
    }
    expect(await adapter.findMany(ledger, {})).toHaveLength(0);
    expect(await adapter.findMany(outboxRows, {})).toHaveLength(0);
    expect(afterCalls).toBe(0);
  });

  it("batch-transition success posts for every unit in one transaction", async () => {
    const { adapter, resource, seed, readPost } = await setup({
      hooks: {
        transactionalAfterTransition: async (_t: any, record: any, _c: any, tx: any) => {
          await tx.insert(ledger, { postId: record.id, note: "posting", amount: record.price });
        },
      },
    });
    const a = await seed("A", 1);
    const b = await seed("B", 2);
    const res = await resource.request("/batch-transition", json({ ids: [a.post.id, b.post.id], action: "submit" }));
    expect(res.status).toBe(200);
    expect((await res.json()).transitioned).toBe(2);
    expect((await readPost(a.post.id)).status).toBe("submitted");
    expect((await readPost(b.post.id)).status).toBe("submitted");
    expect(await adapter.findMany(ledger, {})).toHaveLength(2);
  });

  it("CAS failure: no posting rows, hook never runs", async () => {
    let hookCalls = 0;
    const clientRef: any = {};
    const postRef: any = {};
    const { adapter, client, resource, seed, readPost } = await setup({
      hooks: {
        // Concurrent writer moves the record after prepare evaluated it.
        beforeTransition: async () => {
          await clientRef.current.execute({
            sql: "UPDATE posts SET status = 'submitted', version = 99 WHERE id = ?",
            args: [postRef.id],
          });
        },
        transactionalAfterTransition: async (_t: any, record: any, _c: any, tx: any) => {
          hookCalls++;
          await tx.insert(ledger, { postId: record.id, note: "posting", amount: 1 });
        },
      },
    });
    clientRef.current = client;
    const { post } = await seed();
    postRef.id = post.id;

    const res = await resource.request(`/${post.id}/transition`, json({ action: "submit" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("WORKFLOW_STATE_CHANGED");
    expect(hookCalls).toBe(0);
    expect(await adapter.findMany(ledger, {})).toHaveLength(0);
    expect(await adapter.findMany(outboxRows, {})).toHaveLength(0);
    const after = await readPost(post.id);
    expect(after.version).toBe(99); // only the concurrent writer's change
  });

  it("route selection forces a real transaction under strategy 'none' and with the write-guard configured", async () => {
    for (const appOpts of [{ strategy: "none" }, { atomicity: { writeGuard: true } }]) {
      const { adapter, resource, seed, readPost } = await setup({
        app: appOpts,
        hooks: {
          transactionalAfterTransition: async (_t: any, record: any, _c: any, tx: any) => {
            await tx.insert(ledger, { postId: record.id, note: "posting", amount: 1 });
            throw new Error("rollback proof");
          },
        },
      });
      const { post } = await seed();
      const res = await resource.request(`/${post.id}/transition`, json({ action: "submit" }));
      expect(res.status).toBe(500);
      const after = await readPost(post.id);
      expect(after.status).toBe("draft");
      expect(after.version).toBe(1);
      expect(await adapter.findMany(ledger, {})).toHaveLength(0);
    }
  });

  it("batch-only adapter (D1-shaped, guard configured) refuses before prepare/hooks; non-transition writes unaffected", async () => {
    let txCalls = 0;
    let beforeCalls = 0;
    let hookCalls = 0;
    const { client, resource, seed, readPost } = await setup({
      caps: {
        driver: "d1", batch: true, interactiveTransaction: false, asyncInteractiveTransaction: false,
      },
      onTransaction: () => txCalls++,
      // The guard would make the CAS atomic in a batch; it still
      // cannot run posting logic, so the hook refusal must win.
      app: { atomicity: { writeGuard: true } },
      hooks: {
        beforeTransition: async () => { beforeCalls++; },
        transactionalAfterTransition: async () => { hookCalls++; },
      },
    });
    const { post } = await seed();

    const res = await resource.request(`/${post.id}/transition`, json({ action: "submit" }));
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.code).toBe("TRANSACTIONAL_TRANSITION_UNSUPPORTED");
    expect(body.error.message).toMatch(/D1/);
    expect(body.error.message).toMatch(/does not pretend/);
    expect(beforeCalls).toBe(0); // refused before prepare
    expect(hookCalls).toBe(0);
    expect(txCalls).toBe(0);
    expect((await readPost(post.id)).status).toBe("draft");
    // Refused before prepare: no naming-series number consumed.
    const counter = await client.execute("SELECT value FROM honocube_naming_counter");
    expect(counter.rows).toHaveLength(0);

    const batch = await resource.request("/batch-transition", json({ ids: [post.id], action: "submit" }));
    expect(batch.status).toBe(500);
    expect((await batch.json()).error.code).toBe("TRANSACTIONAL_TRANSITION_UNSUPPORTED");
    expect(beforeCalls).toBe(0);

    // Creates never fire the hook and keep normal (batch) routing
    // (client id, as D1 nested/outbox creates already require).
    const create = await resource.request("/", json({ id: 999, title: "plain create" }));
    expect(create.status).toBe(201);
    expect(hookCalls).toBe(0);
  });

  it("synchronous driver refuses before prepare; drizzle adapter declares asyncInteractiveTransaction honestly", async () => {
    const { adapter, db } = await createTestDb();
    expect(createDrizzleAdapter(db, { dialect: "sqlite", driver: "d1" }).capabilities())
      .toMatchObject({ interactiveTransaction: false, asyncInteractiveTransaction: false });
    expect(createDrizzleAdapter(db, { dialect: "sqlite", driver: "neon-http" }).capabilities())
      .toMatchObject({ interactiveTransaction: false, asyncInteractiveTransaction: false });
    expect(createDrizzleAdapter(db, { dialect: "sqlite", driver: "better-sqlite3" }).capabilities())
      .toMatchObject({ interactiveTransaction: true, asyncInteractiveTransaction: false });
    expect((adapter as any).capabilities())
      .toMatchObject({ driver: "libsql", interactiveTransaction: true, asyncInteractiveTransaction: true });

    let beforeCalls = 0;
    const { resource, seed, readPost } = await setup({
      caps: {
        driver: "better-sqlite3", batch: false,
        interactiveTransaction: true, asyncInteractiveTransaction: false,
      },
      hooks: {
        beforeTransition: async () => { beforeCalls++; },
        transactionalAfterTransition: async () => {},
      },
    });
    const { post } = await seed();
    const res = await resource.request(`/${post.id}/transition`, json({ action: "submit" }));
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("TRANSACTIONAL_TRANSITION_UNSUPPORTED");
    expect(beforeCalls).toBe(0);
    expect((await readPost(post.id)).status).toBe("draft");
  });

  it("dry-run never calls the hook (import preview; no transition dry-run surface exists)", async () => {
    let hookCalls = 0;
    const { resource } = await setup({
      plugins: [createImportPlugin({ imports: [defineImport({ name: "posts-import", sheets: [{ resource: "posts", lookupBy: "title" }] })] })],
      hooks: {
        transactionalAfterTransition: async () => { hookCalls++; },
      },
    });
    const preview = await resource.request("/import", json({
      rows: [{ title: "Preview Row" }], dryRun: true,
    }));
    expect(preview.status).toBe(200);
    expect(hookCalls).toBe(0);
    const exec = await resource.request("/import", json({ rows: [{ title: "Preview Row" }] }));
    expect(exec.status).toBe(200);
    expect(hookCalls).toBe(0); // creates are not transitions
  });
});
