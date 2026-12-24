import { describe, it, expect, vi } from "vitest";
import { sql } from "drizzle-orm";
import { formatMetricValue } from "../../src/kernel/aggregate.js";
import {
  resolveWorkflowState, enforceWorkflowRoles, stripDisallowedFields,
  resolveTransition, enforceWorkflowMutation, normalizeWorkflowTransitions,
  resolveTransitionByAction, allowedWorkflowActions,
} from "../../src/policy/workflow.js";
import { generateSeriesNumber } from "../../src/kernel/naming-series.js";
import {
  assertPivotTenancy, prepareRelationChild, syncRelations,
} from "../../src/kernel/relations.js";
import { restoreResource } from "../../src/kernel/restore.js";
import { transitionResource } from "../../src/kernel/transition.js";
import { createTestDb, posts, comments, tags, postTags } from "../fixtures/db.js";

/**
 * Risk-target coverage: aggregate value shaping (exact decimal/bigint
 * strings must not round through Number), workflow policy branches,
 * naming-series allocation failures, relation tenant stamping, and
 * restore/transition guard rails. Assertions are on outcomes —
 * values, error codes, written rows — not snapshots.
 */

describe("formatMetricValue", () => {
  const intCol = { columnType: "SQLiteInteger", dataType: "number" };
  const decCol = { columnType: "PgNumeric", dataType: "string" };
  const bigCol = { columnType: "PgBigInt53", dataType: "bigint" };
  const tsCol = { columnType: "PgTimestamp", dataType: "date" };
  const textCol = { columnType: "PgText", dataType: "string" };

  it("count: null is 0, safe integers are numbers, huge counts stay exact strings", () => {
    expect(formatMetricValue("count", intCol, null)).toBe(0);
    expect(formatMetricValue("count", intCol, "42")).toBe(42);
    expect(formatMetricValue("count", intCol, 42)).toBe(42);
    expect(formatMetricValue("count", intCol, "9007199254740993")).toBe("9007199254740993");
  });

  it("sum of nothing is 0; avg/min/max of nothing is null", () => {
    expect(formatMetricValue("sum", intCol, null)).toBe(0);
    expect(formatMetricValue("avg", intCol, undefined)).toBeNull();
    expect(formatMetricValue("min", intCol, null)).toBeNull();
    expect(formatMetricValue("max", intCol, null)).toBeNull();
  });

  it("Date min/max stays ISO, never epoch millis", () => {
    const d = new Date("2026-12-19T03:04:05.000Z");
    expect(formatMetricValue("min", tsCol, d)).toBe("2026-12-19T03:04:05.000Z");
    expect(formatMetricValue("max", tsCol, "2026-12-19 03:04:05.5"))
      .toBe("2026-12-19T03:04:05.500Z");
    expect(formatMetricValue("max", tsCol, "2026-12-19T03:04:05+06:00"))
      .toBe("2026-12-18T21:04:05.000Z");
  });

  it("decimal/bigint columns keep exact strings; plain numbers stay numbers", () => {
    expect(formatMetricValue("sum", decCol, "12345678901234567890.10"))
      .toBe("12345678901234567890.10");
    expect(formatMetricValue("avg", decCol, "1.23456789")).toBe("1.23456789");
    expect(formatMetricValue("sum", bigCol, 9007199254740993n)).toBe("9007199254740993");
    expect(formatMetricValue("sum", bigCol, 5n)).toBe("5");
    expect(formatMetricValue("sum", intCol, 5n)).toBe(5);
    expect(formatMetricValue("sum", intCol, 9007199254740993n)).toBe("9007199254740993");
    expect(formatMetricValue("sum", intCol, "9007199254740993")).toBe("9007199254740993");
    expect(formatMetricValue("sum", intCol, "42")).toBe(42);
    expect(formatMetricValue("sum", intCol, " 42 ")).toBe(42);
  });

  it("avg rounds to 4dp for float columns; text min/max stays text", () => {
    expect(formatMetricValue("avg", intCol, "1.23456789")).toBe(1.2346);
    expect(formatMetricValue("avg", intCol, 1.23456789)).toBe(1.2346);
    expect(formatMetricValue("sum", intCol, 12.5)).toBe(12.5);
    expect(formatMetricValue("min", textCol, "apple")).toBe("apple");
    expect(formatMetricValue("max", textCol, "2026-12-19")).toBe("2026-12-19");
    expect(formatMetricValue("sum", intCol, "12.50")).toBe(12.5);
    expect(formatMetricValue("sum", intCol, true)).toBe(true);
  });
});

describe("workflow policy", () => {
  const workflow = {
    field: "status", initial: "draft",
    states: {
      draft: { editable: true },
      review: { allowFields: ["note"], roles: ["editor"] },
      locked: {},
    },
    actions: {
      submit: { from: "draft", to: "review" },
      approve: { from: ["review"], to: "locked", roles: ["manager"] },
      reopen: { from: "*", to: "draft" },
    },
    transitions: [{ from: "locked", to: "review", action: "send-back" }, { from: "draft", to: "locked" }],
  };
  const globalWithRoles = (roles: string[]) => ({
    auth: { getRole: async () => roles },
  });

  it("resolveWorkflowState: defaults, editable states, unknown state", () => {
    expect(resolveWorkflowState(workflow, { status: "review" }))
      .toMatchObject({ statusField: "status", currentState: "review", isStateFullyEditable: false });
    expect(resolveWorkflowState(workflow, {}))
      .toMatchObject({ currentState: "draft", isStateFullyEditable: true });
    expect(resolveWorkflowState({ editableStates: ["open"] }, { status: "open" }))
      .toMatchObject({ statusField: "status", isStateFullyEditable: true });
    expect(resolveWorkflowState({ editableStates: ["open"] }, { status: "closed" }))
      .toMatchObject({ isStateFullyEditable: false });
    expect(resolveWorkflowState({ field: "phase", initial: "new" }, {}))
      .toMatchObject({ statusField: "phase", currentState: "new" });
  });

  it("enforceWorkflowRoles: no roles configured passes; wrong role is 403", async () => {
    await expect(enforceWorkflowRoles({}, {}, {}, "review")).resolves.toBeUndefined();
    await expect(enforceWorkflowRoles(globalWithRoles(["editor"]), { roles: ["editor"] }, {}, "review"))
      .resolves.toBeUndefined();
    await expect(enforceWorkflowRoles(globalWithRoles(["viewer"]), { roles: ["editor"] }, {}, "review"))
      .rejects.toMatchObject({ status: 403, code: "WORKFLOW_FORBIDDEN" });
  });

  it("stripDisallowedFields: strip vs reject, status field exempt, empty allow-list no-op", () => {
    const body: any = { note: "ok", title: "no", status: "review" };
    stripDisallowedFields({}, { allowFields: ["note"] }, body, "status", "review");
    expect(body).toEqual({ note: "ok", status: "review" });
    expect(() => stripDisallowedFields(
      { fieldViolationStrategy: "reject" }, { allowFields: ["note"] },
      { title: "no" }, "status", "review"))
      .toThrow(expect.objectContaining({ status: 403, code: "FIELD_FORBIDDEN" }));
    const untouched: any = { title: "x" };
    stripDisallowedFields({}, {}, untouched, "status", "locked");
    stripDisallowedFields({}, undefined, untouched, "status", "locked");
    expect(untouched).toEqual({ title: "x" });
  });

  it("resolveTransition: same/undefined target is no transition; wildcard and array from match", () => {
    expect(resolveTransition(workflow, "draft", "draft")).toBeUndefined();
    expect(resolveTransition(workflow, "draft", undefined as any)).toBeUndefined();
    expect(resolveTransition(workflow, "draft", "review")).toMatchObject({ action: "submit" });
    expect(resolveTransition(workflow, "locked", "draft")).toMatchObject({ action: "reopen" });
    expect(resolveTransition(workflow, "review", "locked")).toMatchObject({ action: "approve" });
    expect(() => resolveTransition(workflow, "locked", "nowhere"))
      .toThrow(expect.objectContaining({ status: 400, code: "INVALID_TRANSITION" }));
  });

  it("normalizeWorkflowTransitions merges actions and legacy transitions", () => {
    const all = normalizeWorkflowTransitions(workflow);
    expect(all.map((t) => t.action)).toEqual(
      ["submit", "approve", "reopen", "send-back", "locked"]);
    expect(normalizeWorkflowTransitions(undefined)).toEqual([]);
    expect(normalizeWorkflowTransitions({})).toEqual([]);
  });

  it("resolveTransitionByAction: unknown action lists allowed; wrong state is 409", () => {
    expect(resolveTransitionByAction(workflow, "review", "approve"))
      .toMatchObject({ to: "locked" });
    try {
      resolveTransitionByAction(workflow, "draft", "explode");
      expect.unreachable();
    } catch (err: any) {
      expect(err.status).toBe(400);
      expect(err.code).toBe("UNKNOWN_WORKFLOW_ACTION");
      expect(err.details.allowedActions).toContain("submit");
    }
    expect(() => resolveTransitionByAction(workflow, "draft", "approve"))
      .toThrow(expect.objectContaining({ status: 409, code: "INVALID_TRANSITION" }));
  });

  it("enforceWorkflowMutation: no workflow, editable, locked delete, strip, reject", async () => {
    await expect(enforceWorkflowMutation({}, {}, { status: "locked" }, {}, ["title"]))
      .resolves.toEqual(new Set());
    const config = { name: "docs", workflow };
    await expect(enforceWorkflowMutation(globalWithRoles([]), config, { status: "draft" }, {}, ["title"]))
      .resolves.toEqual(new Set());
    // Locked state, delete (fields undefined) refuses.
    await expect(enforceWorkflowMutation(globalWithRoles([]), config, { status: "locked" }, {}, undefined))
      .rejects.toMatchObject({ status: 403, code: "WORKFLOW_LOCKED" });
    // Locked state with no allowFields refuses modification.
    await expect(enforceWorkflowMutation(globalWithRoles([]), config, { status: "locked" }, {}, ["title"]))
      .rejects.toMatchObject({ code: "WORKFLOW_LOCKED" });
    // Review state: note allowed, title stripped, status exempt.
    await expect(enforceWorkflowMutation(
      globalWithRoles(["editor"]), config, { status: "review" }, {}, ["note", "title", "status"]))
      .resolves.toEqual(new Set(["title"]));
    await expect(enforceWorkflowMutation(
      globalWithRoles(["editor"]), { ...config, fieldViolationStrategy: "reject" },
      { status: "review" }, {}, ["title"]))
      .rejects.toMatchObject({ code: "FIELD_FORBIDDEN" });
    // Wrong role in review state refuses before field checks.
    await expect(enforceWorkflowMutation(
      globalWithRoles(["viewer"]), config, { status: "review" }, {}, ["note"]))
      .rejects.toMatchObject({ code: "WORKFLOW_FORBIDDEN" });
  });

  it("allowedWorkflowActions filters by state, role, permission and guard", async () => {
    const wf = {
      initial: "draft",
      actions: {
        submit: { from: "draft", to: "review" },
        approve: { from: "review", to: "locked" },
        guarded: { from: "draft", to: "review", guard: async () => false },
        exploding: { from: "draft", to: "review", guard: async () => { throw new Error("x"); } },
        managers: { from: "draft", to: "review", roles: ["manager"] },
        permitted: { from: "draft", to: "review", permission: "docs:submit" },
      },
    };
    const config = { name: "docs", workflow: wf };
    const globalConfig = {
      auth: {
        getRole: async () => ["editor"],
        can: async (_ctx: any, permission: string) => permission === "docs:submit",
      },
    };
    await expect(allowedWorkflowActions(globalConfig, config, { status: "draft" }, {}))
      .resolves.toEqual(["submit", "permitted"]);
    await expect(allowedWorkflowActions(globalConfig, { name: "x" }, {}, {}))
      .resolves.toEqual([]);
    const managerGlobal = { auth: { ...globalConfig.auth, getRole: async () => ["manager"] } };
    await expect(allowedWorkflowActions(managerGlobal, config, { status: "draft" }, {}))
      .resolves.toContain("managers");
  });
});

describe("naming series branches", () => {
  const fakeTx = (overrides: any = {}) => ({
    getDialect: () => "sqlite",
    getSql: () => sql,
    queryRaw: vi.fn(async () => [{ value: 7 }]),
    getOperators: () => ({ and: (...a: any[]) => a }),
    getColumn: () => ({}),
    findMany: vi.fn(async () => []),
    ...overrides,
  });
  const config = (namingSeries: any) => ({ name: "invoices", table: {}, namingSeries });

  it("no namingSeries configured yields empty string", async () => {
    await expect(generateSeriesNumber({ name: "x" }, {}, {}, {}, undefined, fakeTx()))
      .resolves.toBe("");
  });

  it("counter table allocation pads and partitions by prefix+suffix", async () => {
    const tx = fakeTx();
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: "INV-{#####}-BD" }), {}, {}, {}, undefined, tx))
      .resolves.toBe("INV-00007-BD");
    expect(tx.queryRaw).toHaveBeenCalledTimes(1);
  });

  it("pattern tokens: function pattern, payload fields, tenant, missing field", async () => {
    const tx = fakeTx({ queryRaw: vi.fn(async () => [{ value: 3 }]) });
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: async () => "{branch}-{tenantId}-{missing}-{##}" }),
      {}, { branch: "DHK", tenantId: "t1" }, {}, undefined, tx))
      .resolves.toBe("DHK-t1--03");
  });

  it("custom counter port receives prefix, suffix, series key and tenant", async () => {
    const counter = { getNext: vi.fn(async () => 12) };
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: "INV-####", counter }),
      {}, { tenantId: "t9" }, {}, undefined, fakeTx()))
      .resolves.toBe("INV-0012");
    expect(counter.getNext).toHaveBeenCalledWith(expect.objectContaining({
      prefix: "INV-", suffix: "", seriesKey: "INV-", tenantId: "t9",
    }));
  });

  it("array tenant without a stamped write tenant is a loud 400", async () => {
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: "INV-####" }), {}, {}, {},
      { isTenancyActive: true, isBypassed: false, tenantVal: ["t1", "t2"], tenantField: "tenantId" },
      fakeTx()))
      .rejects.toMatchObject({ status: 400, code: "NAMING_TENANT_AMBIGUOUS" });
    // Stamped payload tenant wins over the array.
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: "INV-####" }), {}, { tenantId: "t2" }, {},
      { isTenancyActive: true, isBypassed: false, tenantVal: ["t1", "t2"], tenantField: "tenantId" },
      fakeTx()))
      .resolves.toBe("INV-0007");
  });

  it("invalid timezone and invalid counter table refuse loudly", async () => {
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: "INV-{YYYY}-####", timezone: "Mars/Olympus" }),
      {}, {}, {}, undefined, fakeTx()))
      .rejects.toMatchObject({ code: "NAMING_TIMEZONE_INVALID" });
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: "INV-####", counterTable: "bad;name" }),
      {}, {}, {}, undefined, fakeTx()))
      .rejects.toMatchObject({ code: "NAMING_COUNTER_TABLE_INVALID" });
  });

  it("missing counter table fails with setup guidance, never a scan fallback", async () => {
    const tx = fakeTx({
      queryRaw: vi.fn(async () => {
        throw new Error("Failed query", { cause: new Error("no such table: honocube_naming_counter") });
      }),
    });
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: "INV-####" }), {}, {}, {}, undefined, tx))
      .rejects.toMatchObject({ status: 500, code: "NAMING_COUNTER_TABLE_MISSING" });
    expect(tx.findMany).not.toHaveBeenCalled();
  });

  it("counter returning no value and mysql packet without insertId both fail loud", async () => {
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: "INV-####" }), {}, {}, {}, undefined,
      fakeTx({ queryRaw: vi.fn(async () => []) })))
      .rejects.toMatchObject({ code: "NAMING_COUNTER_FAILED" });
    const mysqlTx = fakeTx({
      getDialect: () => "mysql",
      queryRaw: vi.fn(async () => [{ insertId: 11 }]),
    });
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: "INV-####" }), {}, {}, {}, undefined, mysqlTx))
      .resolves.toBe("INV-0011");
    const mysqlBad = fakeTx({
      getDialect: () => "mysql",
      queryRaw: vi.fn(async () => [{}]),
    });
    await expect(generateSeriesNumber(
      config({ field: "code", pattern: "INV-####" }), {}, {}, {}, undefined, mysqlBad))
      .rejects.toMatchObject({ code: "NAMING_COUNTER_FAILED" });
  });

  it("legacy scan: numeric max incl. suffix/pad overflow, tracker reuse, tenant condition", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tx = fakeTx({
      findMany: vi.fn(async () => [
        { code: "INV-99999-BD" }, { code: "INV-00042-BD" },
        { code: "OTHER-12345-BD" }, { code: "INV-abc-BD" }, { code: null },
      ]),
    });
    const tracker = new Map<string, number>();
    const cfg = config({ field: "code", pattern: "INV-{#####}-BD", legacyScan: true });
    await expect(generateSeriesNumber(cfg, {}, {}, {}, { tenantCondition: {} }, tx, tracker))
      .resolves.toBe("INV-100000-BD");
    // Tracker short-circuits the scan for the next allocation in-batch.
    await expect(generateSeriesNumber(cfg, {}, {}, {}, undefined, tx, tracker))
      .resolves.toBe("INV-100001-BD");
    expect(tx.findMany).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("legacyScan"));
    warn.mockRestore();
  });

  it("date tokens resolve in the configured timezone", async () => {
    const tx = fakeTx({ queryRaw: vi.fn(async () => [{ value: 1 }]) });
    const out = await generateSeriesNumber(
      config({ field: "code", pattern: "INV-{YYYY}{MM}{DD}-##", timezone: "Asia/Dhaka" }),
      {}, {}, {}, undefined, tx);
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(new Date());
    const get = (t: string) => parts.find((p) => p.type === t)!.value;
    expect(out).toBe(`INV-${get("year")}${get("month")}${get("day")}-01`);
  });
});

describe("relation tenant stamping and sync strategies", () => {
  const tenancy = (overrides: any = {}) => ({
    isTenancyActive: true, isBypassed: false,
    tenantVal: "t1", tenantField: "tenantId", ...overrides,
  });

  it("prepareRelationChild stamps the single tenant and refuses tenant hopping", async () => {
    const { adapter } = await createTestDb();
    const rel = { table: posts };
    await expect(prepareRelationChild(rel, { title: "x" }, {}, tenancy(), adapter))
      .resolves.toMatchObject({ title: "x", tenantId: "t1" });
    await expect(prepareRelationChild(rel, { title: "x", tenantId: "t2" }, {}, tenancy(), adapter))
      .rejects.toMatchObject({ status: 403, code: "TENANT_ACCESS_DENIED" });
    await expect(prepareRelationChild(rel, { title: "x", tenantId: "t1" }, {}, tenancy(), adapter))
      .resolves.toMatchObject({ tenantId: "t1" });
    // Ambiguous multi-tenant caller must name the tenant.
    await expect(prepareRelationChild(rel, { title: "x" }, {},
      tenancy({ tenantVal: ["t1", "t2"] }), adapter))
      .rejects.toMatchObject({ status: 400, code: "TENANT_REQUIRED" });
    await expect(prepareRelationChild(rel, { title: "x", tenantId: "t2" }, {},
      tenancy({ tenantVal: ["t1", "t2"] }), adapter))
      .resolves.toMatchObject({ tenantId: "t2" });
    // Bypassed / inactive tenancy stamps nothing.
    await expect(prepareRelationChild(rel, { title: "x" }, {},
      tenancy({ isBypassed: true }), adapter)).resolves.toEqual({ title: "x" });
    // Table without a tenant column is left alone.
    await expect(prepareRelationChild({ table: comments }, { author: "a" }, {}, tenancy(), adapter))
      .resolves.toEqual({ author: "a" });
  });

  it("assertPivotTenancy: cross-tenant target is 404, global target and bypass pass", async () => {
    const { adapter } = await createTestDb();
    const tag: any = await adapter.insert(tags, { name: "news" });
    const rel = {
      table: postTags, targetTable: posts,
      referenceKey: "tagId", targetReferenceKey: "id",
    };
    // posts has a tenant column; the target post does not exist in t1.
    await expect(assertPivotTenancy(adapter, rel, [{ tagId: 999 }], tenancy()))
      .rejects.toMatchObject({ status: 404 });
    const post: any = await adapter.insert(posts, { title: "p", tenantId: "t1" });
    await expect(assertPivotTenancy(adapter, rel, [{ tagId: post.id }], tenancy()))
      .resolves.toBeUndefined();
    await expect(assertPivotTenancy(adapter, rel, [{ tagId: post.id }],
      tenancy({ tenantVal: ["t1", "t2"] }))).resolves.toBeUndefined();
    await expect(assertPivotTenancy(adapter, rel, [{ tagId: 999 }],
      tenancy({ isBypassed: true }))).resolves.toBeUndefined();
    await expect(assertPivotTenancy(adapter, { table: postTags }, [{ tagId: 999 }], tenancy()))
      .resolves.toBeUndefined();
    // Global target (tags has no tenant column) is not forced.
    await expect(assertPivotTenancy(adapter,
      { ...rel, targetTable: tags }, [{ tagId: tag.id }], tenancy()))
      .resolves.toBeUndefined();
    // Null references are skipped.
    await expect(assertPivotTenancy(adapter, rel, [{ tagId: null }, {}], tenancy()))
      .resolves.toBeUndefined();
  });

  it("syncRelations replace/append/upsert write the expected rows", async () => {
    const { adapter } = await createTestDb();
    const post: any = await adapter.insert(posts, { title: "p" });
    const rel = { table: comments, foreignKey: "postId" };
    const run = async (stmts: any[]) => { for (const s of stmts) await s; };
    const list = () => adapter.findMany(comments, {});

    await run(await syncRelations(adapter, rel, post.id,
      [{ author: "a", content: "one" }, { author: "b", content: "two" }], false));
    expect((await list()).map((r: any) => r.content).sort()).toEqual(["one", "two"]);

    // Append keeps existing children.
    await run(await syncRelations(adapter, { ...rel, strategy: "append" }, post.id,
      [{ author: "c", content: "three" }], false));
    expect(await list()).toHaveLength(3);

    // Replace drops the old set.
    await run(await syncRelations(adapter, rel, post.id,
      [{ author: "d", content: "only" }], false));
    expect((await list()).map((r: any) => r.content)).toEqual(["only"]);

    // Upsert by id updates in place and inserts new children.
    const existing: any = (await list())[0];
    await run(await syncRelations(adapter, { ...rel, strategy: "upsert" }, post.id,
      [{ id: existing.id, author: "d", content: "edited" },
       { author: "e", content: "fresh" }], false));
    const after = await list();
    expect(after.map((r: any) => r.content).sort()).toEqual(["edited", "fresh"]);
    expect(after.find((r: any) => r.content === "edited").id).toBe(existing.id);
  });
});

describe("restore / transition guard rails (deps level)", () => {
  const fakeContext = (id: string, body: any = {}) => ({
    req: { param: () => id, json: async () => body },
    json: (payload: any) => payload,
  });
  const baseDeps = (overrides: any = {}) => ({
    config: { name: "posts", table: posts, softDelete: "deletedAt", workflow: { initial: "draft" } },
    globalConfig: {},
    getAdapter: () => overrides.adapter,
    getContext: async () => ({}),
    checkRateLimit: async () => {},
    checkAccess: async () => true,
    resolveTenancyContext: async () => ({}),
    buildConstraintConditions: () => [],
    buildRecordPredicate: () => ({}),
    writePipeline: { executeWrites: vi.fn(async () => ({ written: [{ record: { id: 1 } }] })) },
    finalize: async (record: any) => record,
    resolveWith: () => undefined,
    versionControl: undefined,
    ...overrides,
  });

  it("restore without softDelete and transition without workflow are 400s", async () => {
    const deps = baseDeps({ adapter: {} });
    deps.config = { name: "posts", table: posts };
    await expect(restoreResource(deps, fakeContext("1")))
      .rejects.toMatchObject({ status: 400, code: "SOFT_DELETE_NOT_CONFIGURED" });
    await expect(transitionResource(deps, fakeContext("1", { action: "submit" })))
      .rejects.toMatchObject({ status: 400, code: "WORKFLOW_NOT_CONFIGURED" });
  });

  it("restore of a live/invisible record is 404 before any write", async () => {
    const writePipeline = { executeWrites: vi.fn() };
    const deps = baseDeps({
      adapter: { findFirst: async () => null },
      writePipeline,
    });
    await expect(restoreResource(deps, fakeContext("9")))
      .rejects.toMatchObject({ status: 404 });
    expect(writePipeline.executeWrites).not.toHaveBeenCalled();
  });

  it("restore unique-conflict pre-check names the field and value", async () => {
    const { adapter } = await createTestDb();
    const trashed: any = await adapter.insert(posts,
      { title: "old", slug: "taken", deletedAt: "2026-01-01" });
    await adapter.insert(posts, { title: "live", slug: "taken" });
    const deps = baseDeps({
      adapter,
      config: {
        name: "posts", table: posts, softDelete: "deletedAt",
        uniqueFields: ["slug"],
      },
    });
    await expect(restoreResource(deps, fakeContext(String(trashed.id))))
      .rejects.toMatchObject({
        status: 409, code: "UNIQUE_CONFLICT",
        details: { field: "slug", value: "taken" },
      });
  });

  it("restore maps a database unique error to 409 and rethrows others", async () => {
    const { adapter } = await createTestDb();
    const trashed: any = await adapter.insert(posts,
      { title: "old", deletedAt: "2026-01-01" });
    const uniqueDeps = baseDeps({
      adapter,
      writePipeline: {
        executeWrites: async () => { throw new Error("UNIQUE constraint failed: posts.slug"); },
      },
    });
    await expect(restoreResource(uniqueDeps, fakeContext(String(trashed.id))))
      .rejects.toMatchObject({ status: 409, code: "UNIQUE_CONFLICT" });
    const otherDeps = baseDeps({
      adapter,
      writePipeline: {
        executeWrites: async () => { throw new Error("disk full"); },
      },
    });
    await expect(restoreResource(otherDeps, fakeContext(String(trashed.id))))
      .rejects.toThrow("disk full");
  });

  it("transition of an invisible record is 404; expectedVersion rides the unit", async () => {
    const missing = baseDeps({ adapter: { findFirst: async () => null } });
    await expect(transitionResource(missing, fakeContext("9", { action: "submit" })))
      .rejects.toMatchObject({ status: 404 });

    const executeWrites = vi.fn(async () => ({ written: [{ record: { id: 1, status: "review" } }] }));
    const deps = baseDeps({
      adapter: { findFirst: async () => ({ id: 1, status: "draft", version: 3 }) },
      writePipeline: { executeWrites },
      versionControl: { field: "version" },
    });
    const res = await transitionResource(deps,
      fakeContext("1", { action: "submit", reason: "ready", expectedVersion: 3, expectedState: "draft" }));
    expect(res).toMatchObject({ success: true, data: { id: 1, status: "review" } });
    const unit = executeWrites.mock.calls[0][1][0];
    expect(unit).toMatchObject({
      kind: "update", authorizeAction: "transition",
      transitionAction: "submit", transitionReason: "ready",
      expectedState: "draft", requireVersion: true,
      data: { version: 3 }, skipValidator: true,
    });
  });
});
