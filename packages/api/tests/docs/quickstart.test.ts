import { describe, it, expect } from "vitest";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Docs anti-rot (P0.5a): the quickstart / installation / tenancy-guide
 * snippets are extracted from the markdown and executed, so a doc that
 * returns 403 (the old quickstart) fails the suite instead of a reader.
 *
 * Snippets are plain-JS-valid TypeScript with a marker comment; the only
 * rewrite is `@honocube/api` -> the workspace source entrypoint.
 */
const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../../..");

function extractSnippet(markdownPath: string, marker: string): string {
  const md = readFileSync(join(repoRoot, markdownPath), "utf8");
  const fences = [...md.matchAll(/```(?:typescript|ts)\n([\s\S]*?)```/g)].map((m) => m[1]);
  const snippet = fences.find((f) => f.includes(marker));
  if (!snippet) throw new Error(`No snippet marked ${marker} in ${markdownPath}`);
  return snippet;
}

async function loadSnippet(markdownPath: string, marker: string): Promise<any> {
  const snippet = extractSnippet(markdownPath, marker).replaceAll(
    '"@honocube/api"',
    '"../../src/index.js"'
  );
  const unique = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const file = join(here, `.generated-${marker.replace(/[^a-z-]/g, "")}-${unique}.mjs`);
  writeFileSync(file, snippet);
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = ":memory:";
  try {
    return await import(file);
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
    rmSync(file, { force: true });
  }
}

async function assertQuickstart(api: any) {
  const create = await api.request("/posts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Hello", content: "First post" }),
  });
  expect(create.status).toBe(201);
  const created = await create.json();
  expect(created.data.title).toBe("Hello");

  const list = await api.request("/posts");
  expect(list.status).toBe(200);
  expect((await list.json()).data).toHaveLength(1);

  const detail = await api.request(`/posts/${created.data.id}`);
  expect(detail.status).toBe(200);

  const aggregate = await api.request("/posts/aggregate?metrics=count");
  expect(aggregate.status).toBe(200);

  const docs = await api.request("/docs");
  expect(docs.status).toBe(200);

  const spec = await api.request("/openapi.json");
  expect(spec.status).toBe(200);
  expect((await spec.json()).openapi).toBe("3.1.0");
}

// Snippet imports compile the whole kernel on a cold worker; the
// default 5s test timeout is too tight under full-suite load.
const DOCS_TIMEOUT = 30_000;

describe("docs quickstart (P0.5a)", () => {
  it("packages/api/README.md snippet returns 201/200s", async () => {
    const readme = readFileSync(join(repoRoot, "packages/api/README.md"), "utf8");
    // Install line must name everything the snippet imports.
    expect(readme).toContain("npm install @honocube/api hono drizzle-orm zod @libsql/client");
    const mod = await loadSnippet("packages/api/README.md", "honocube-quickstart");
    await assertQuickstart(mod.default);
  }, DOCS_TIMEOUT);

  it("apps/docs installation snippet returns 201/200s", async () => {
    const mod = await loadSnippet(
      "apps/docs/docs/getting-started/installation.md",
      "honocube-quickstart"
    );
    await assertQuickstart(mod.default);
  }, DOCS_TIMEOUT);
});

describe("docs multi-tenancy guide snippet (P0.5a)", () => {
  const headers = (h: Record<string, string>) => ({
    "content-type": "application/json",
    ...h,
  });
  const adminA = headers({
    "x-role": "admin",
    "x-tenant-id": "org_a",
    "x-permissions": "projects:read,projects:create,projects:update,projects:delete",
  });

  it("enforces tenant isolation, permissions, and field rules as documented", async () => {
    const mod = await loadSnippet(
      "apps/docs/docs/guides/multi-tenancy-and-rbac.md",
      "honocube-tenancy-guide"
    );
    const api = mod.default;

    // Create as tenant A: tenant stamped server-side, budget visible to admin.
    const create = await api.request("/projects", {
      method: "POST",
      headers: adminA,
      body: JSON.stringify({ name: "Alpha", budget: 100 }),
    });
    expect(create.status).toBe(201);
    const created = (await create.json()).data;
    expect(created.tenantId).toBe("org_a");
    expect(created.budget).toBe(100);

    // A payload naming another tenant is refused, not silently restamped.
    const spoof = await api.request("/projects", {
      method: "POST",
      headers: adminA,
      body: JSON.stringify({ name: "Spoof", tenantId: "org_b" }),
    });
    expect(spoof.status).toBe(403);
    expect((await spoof.json()).error.code).toBe("TENANT_ACCESS_DENIED");

    // Viewer in tenant A: rows visible, budget stripped.
    const viewerList = await api.request("/projects", {
      headers: headers({ "x-role": "viewer", "x-tenant-id": "org_a", "x-permissions": "projects:read" }),
    });
    expect(viewerList.status).toBe(200);
    const viewerRows = (await viewerList.json()).data;
    expect(viewerRows.length).toBeGreaterThan(0);
    expect(viewerRows[0].budget).toBeUndefined();

    // Finance may read budget.
    const financeList = await api.request("/projects", {
      headers: headers({ "x-role": "finance", "x-tenant-id": "org_a", "x-permissions": "projects:read" }),
    });
    expect((await financeList.json()).data[0].budget).toBe(100);

    // Tenant B sees nothing; cross-tenant detail is 404, not 403.
    const listB = await api.request("/projects", {
      headers: headers({ "x-role": "admin", "x-tenant-id": "org_b", "x-permissions": "projects:read" }),
    });
    expect(listB.status).toBe(200);
    expect((await listB.json()).data).toHaveLength(0);

    const detailB = await api.request(`/projects/${created.id}`, {
      headers: headers({ "x-role": "admin", "x-tenant-id": "org_b", "x-permissions": "projects:read" }),
    });
    expect(detailB.status).toBe(404);

    // No resolved tenant -> 400 TENANT_REQUIRED.
    const noTenant = await api.request("/projects", {
      headers: headers({ "x-role": "admin", "x-permissions": "projects:read" }),
    });
    expect(noTenant.status).toBe(400);
    expect((await noTenant.json()).error.code).toBe("TENANT_REQUIRED");

    // Tenant but no permission -> 403 via auth.can.
    const noPermission = await api.request("/projects", {
      headers: headers({ "x-role": "viewer", "x-tenant-id": "org_a" }),
    });
    expect(noPermission.status).toBe(403);

    // Non-admin writing budget -> 403 FIELD_FORBIDDEN (reject strategy);
    // the same create without budget succeeds.
    const editorBudget = await api.request("/projects", {
      method: "POST",
      headers: headers({ "x-role": "editor", "x-tenant-id": "org_a", "x-permissions": "projects:create" }),
      body: JSON.stringify({ name: "Beta", budget: 5 }),
    });
    expect(editorBudget.status).toBe(403);
    expect((await editorBudget.json()).error.code).toBe("FIELD_FORBIDDEN");

    const editorOk = await api.request("/projects", {
      method: "POST",
      headers: headers({ "x-role": "editor", "x-tenant-id": "org_a", "x-permissions": "projects:create" }),
      body: JSON.stringify({ name: "Beta" }),
    });
    expect(editorOk.status).toBe(201);

    // Docs guarded by authorize: admin 200, viewer 403.
    expect((await api.request("/docs", { headers: adminA })).status).toBe(200);
    const viewerDocs = await api.request("/docs", {
      headers: headers({ "x-role": "viewer", "x-tenant-id": "org_a", "x-permissions": "projects:read" }),
    });
    expect(viewerDocs.status).toBe(403);
  }, DOCS_TIMEOUT);
});
