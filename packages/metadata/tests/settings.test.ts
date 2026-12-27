import { describe, it, expect } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { tenantScope } from "@honocube/contracts";
import { createApp } from "@honocube/api";
import {
  createMemorySettingsStore,
  createSettingsPlugin,
  createSettingsService,
} from "../src/settings.js";
import { createDrizzleSettingsStore } from "../src/drizzle.js";
import { declareSettingsTable } from "../src/schema/sqlite.js";

describe("tenant settings / singleton", () => {
  it("single mode: one bucket, no tenant anywhere, defaults apply", async () => {
    const settings = createSettingsService({
      store: createMemorySettingsStore(),
      tenancy: { mode: "single" },
      defaults: { baseCurrency: "BDT", "company.timezone": "Asia/Dhaka" },
    });
    expect(await settings.get("baseCurrency")).toBe("BDT");
    await settings.set("baseCurrency", "USD");
    expect(await settings.get("baseCurrency")).toBe("USD");
    expect(await settings.list()).toEqual({
      baseCurrency: "USD",
      "company.timezone": "Asia/Dhaka",
    });
    await settings.delete("baseCurrency");
    expect(await settings.get("baseCurrency")).toBe("BDT");
    // A tenant scope in single mode is a wiring bug, loud.
    await expect(settings.get("baseCurrency", tenantScope("t1"))).rejects.toThrow(
      /single mode/
    );
  });

  it("multi mode: per-tenant isolation, fail closed without tenant", async () => {
    const settings = createSettingsService({
      store: createMemorySettingsStore(),
      defaults: { baseCurrency: "USD" },
      validators: {
        baseCurrency: (v) => typeof v === "string" && /^[A-Z]{3}$/.test(v),
      },
    });
    await settings.set("baseCurrency", "BDT", tenantScope("dhaka-co"));
    expect(await settings.get("baseCurrency", tenantScope("dhaka-co"))).toBe("BDT");
    // Another tenant sees only the default, never dhaka-co's value.
    expect(await settings.get("baseCurrency", tenantScope("other-co"))).toBe("USD");
    expect(await settings.list(tenantScope("other-co"))).toEqual({
      baseCurrency: "USD",
    });
    await expect(settings.get("baseCurrency")).rejects.toThrow(/resolved tenant/);
    await expect(
      settings.set("baseCurrency", "taka", tenantScope("dhaka-co"))
    ).rejects.toThrow(/rejected/);
    await expect(
      settings.set("bad key!", "x", tenantScope("dhaka-co"))
    ).rejects.toThrow(/Setting key/);
  });

  it("routes: tenant from context only, default deny", async () => {
    const plugin = createSettingsPlugin({
      store: createMemorySettingsStore(),
      authorize: async () => true,
    });
    const app = createApp({
      adapter: {} as any,
      getContext: (c: any) => ({ tenantId: c.req.header("x-tenant") || undefined }),
      plugins: [plugin],
    } as any);
    const api = app.defineApi({});
    const as = (tenant?: string) => ({
      headers: {
        "content-type": "application/json",
        ...(tenant ? { "x-tenant": tenant } : {}),
      },
    });

    const put = await api.request("/settings/baseCurrency", {
      method: "PUT",
      ...as("tenant-a"),
      body: JSON.stringify({ value: "BDT" }),
    });
    expect(put.status).toBe(200);
    const own = (await (await api.request("/settings/baseCurrency", as("tenant-a"))).json()) as any;
    expect(own.data.value).toBe("BDT");
    // Other tenant: absent. No tenant: 403, never a global bucket.
    expect((await api.request("/settings/baseCurrency", as("tenant-b"))).status).toBe(404);
    expect((await api.request("/settings/baseCurrency", as())).status).toBe(403);

    const denyApp = createApp({
      adapter: {} as any,
      getContext: () => ({ tenantId: "tenant-a" }),
      plugins: [createSettingsPlugin({ store: createMemorySettingsStore() })],
    } as any);
    expect((await denyApp.defineApi({}).request("/settings")).status).toBe(403);
  });

  it("drizzle store (sqlite live): JSON types round-trip, tenant-scoped SQL", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(
      `CREATE TABLE settings (tenant_id TEXT NOT NULL DEFAULT '', key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL, UNIQUE (tenant_id, key))`
    );
    const settings = createSettingsService({
      store: createDrizzleSettingsStore({ db, table: declareSettingsTable() }),
    });
    const a = tenantScope("tenant-a");
    await settings.set("baseCurrency", "BDT", a);
    await settings.set("fiscalYearStartMonth", 7, a);
    await settings.set("company.profile", { name: "Dhaka Co", vat: null }, a);
    await settings.set("nullable", null, a);
    expect(await settings.get("baseCurrency", a)).toBe("BDT");
    expect(await settings.get("fiscalYearStartMonth", a)).toBe(7);
    expect(await settings.get("company.profile", a)).toEqual({
      name: "Dhaka Co",
      vat: null,
    });
    expect(await settings.get("nullable", a)).toBeNull();
    expect(await settings.get("baseCurrency", tenantScope("tenant-b"))).toBeUndefined();
    // Upsert same key replaces, never duplicates.
    await settings.set("baseCurrency", "USD", a);
    expect(await settings.get("baseCurrency", a)).toBe("USD");
    expect(Object.keys(await settings.list(a))).toHaveLength(4);
    await client.close();
  });
});
