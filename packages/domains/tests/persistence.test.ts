import { describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createDrizzleTenantDomainStore } from "../src/drizzle.js";
import { declareTenantDomainTable } from "../src/schema/sqlite.js";
import { createPersistentDomainManager } from "../src/manager.js";
import { createDomainsPlugin } from "../src/plugin.js";
import { createApp } from "@honocube/api";

describe("Persistent tenant domain registry (issue #360)", () => {
  it("retains verification and primary state and rejects arbitrary tenant subdomains", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(readFileSync(join(__dirname, "../schema/sqlite.sql"), "utf8"));
    const table = declareTenantDomainTable();
    const store = createDrizzleTenantDomainStore({ db, table });
    const manager = await createPersistentDomainManager({ store, rootDomain: "example.test", verifyDns: async () => ({ verified: true }) });

    const first = await manager.registerDomain({ tenantId: "tenant-a", domain: "one.example.test", isPrimary: true });
    const second = await manager.registerDomain({ tenantId: "tenant-a", domain: "two.example.test", isPrimary: true });
    expect(first.type).toBe("subdomain");
    expect((await manager.verifyDomain(second.id)).mapping.status).toBe("active");
    expect((await manager.resolveTenantFromHost("one.example.test")).tenantId).toBe("tenant-a");
    expect((await manager.resolveTenantFromHost("other.example.test")).tenantId).toBe(null);
    expect(manager.listDomains("tenant-a").find((d) => d.id === first.id)?.isPrimary).toBe(false);
    expect(manager.listDomains("tenant-a").find((d) => d.id === second.id)?.isPrimary).toBe(true);

    const restored = await createPersistentDomainManager({ store, rootDomain: "example.test" });
    expect((await restored.resolveTenantFromHost("two.example.test")).tenantId).toBe("tenant-a");
    expect(restored.getDomain(first.id)?.isPrimary).toBe(false);
    const app = createApp({
      adapter: {} as any,
      plugins: [createDomainsPlugin({ public: true, store, rootDomain: "example.test", verifyDns: async () => ({ verified: true }) })],
    });
    const response = await app.defineApi({}).request("/domains/resolve?host=two.example.test");
    expect(response.status).toBe(200);
    expect(((await response.json()) as any).data.tenantId).toBe("tenant-a");
    expect(await manager.removeDomain(first.id)).toBe(true);
    expect(await restored.hydrate());
    expect(restored.getDomain(first.id)).toBeUndefined();
  });
});
