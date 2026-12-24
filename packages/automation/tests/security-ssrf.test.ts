import { describe, it, expect, vi } from "vitest";
import { createApp } from "@honocube/api";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createDrizzleAdapter } from "@honocube/api";
import { createAutomationEngine, createAutomationPlugin, createMemoryAutomationRuleStore, createMemoryAutomationRunStore } from "../src/plugin.js";

const stores = () => ({
  ruleStore: createMemoryAutomationRuleStore(),
  runStore: createMemoryAutomationRunStore(),
});
import type { AutomationRule } from "@honocube/contracts";

const webhookRule = (id: string, target: string, options?: any): AutomationRule => ({
  id,
  name: id,
  enabled: true,
  resource: "tickets",
  event: "create",
  actions: [{ type: "webhook_post", target, options }],
});

const fire = (engine: any) =>
  engine.processEvent({
    id: "e1",
    type: "create",
    resource: "tickets",
    data: { id: 7 },
    timestamp: Date.now(),
  });

describe("C3 automation webhook_post SSRF", () => {
  it("refuses blocked rules at registration", async () => {
    const engine = createAutomationEngine({ ...stores(), fetchFn: vi.fn() as any });
    await expect(engine.addRule(webhookRule("r1", "https://169.254.169.254/")))
      .rejects.toMatchObject({ code: "OUTBOUND_URL_BLOCKED", reason: "PRIVATE_HOST" });
    await expect(engine.addRule(webhookRule("r2", "http://hooks.example.com/")))
      .rejects.toMatchObject({ reason: "SCHEME_NOT_ALLOWED" });
    // Rule-author options cannot widen the operator policy.
    await expect(
      engine.addRule(webhookRule("r3", "https://127.0.0.1/", { allowPrivateHosts: true, allowHttp: true }))
    ).rejects.toMatchObject({ reason: "PRIVATE_HOST" });

    expect(() =>
      createAutomationEngine({ ...stores(), initialRules: [webhookRule("r4", "https://10.0.0.1/")] })
    ).toThrowError(expect.objectContaining({ code: "OUTBOUND_URL_BLOCKED" }));

    await engine.addRule(webhookRule("ok", "https://hooks.example.com/"));
    await expect(engine.updateRule("ok", { actions: [{ type: "webhook_post", target: "https://[::1]/" }] }))
      .rejects.toMatchObject({ reason: "PRIVATE_HOST" });
  });

  it("never fetches a blocked destination at dispatch (DNS rebinding included)", async () => {
    const fetchFn = vi.fn(async () => new Response("secret"));
    // Name passes literal checks; the resolver port reveals a private
    // answer, so dispatch must block before fetching.
    const engine = createAutomationEngine({
      ...stores(),
      fetchFn: fetchFn as any,
      outbound: { resolveHost: async () => ["169.254.169.254"] },
      initialRules: [webhookRule("r1", "https://rebind.example.com/hook")],
    });
    const results = await fire(engine);
    expect(fetchFn).not.toHaveBeenCalled();
    const result = results[0].actionDetails[0].result;
    expect(result.dispatched).toBe(false);
    expect(result.error).toContain("PRIVATE_RESOLVED_ADDRESS");
    // Response bodies are never returned to the rule author.
    expect(JSON.stringify(results)).not.toContain("secret");
  });

  it("dispatches public https with transport headers protected and a timeout", async () => {
    const fetchFn = vi.fn(async () => new Response("ok", { status: 200 }));
    const engine = createAutomationEngine({
      ...stores(),
      fetchFn: fetchFn as any,
      initialRules: [
        webhookRule("r1", "https://hooks.example.com/hook", {
          headers: { Host: "169.254.169.254", "Content-Length": "0", "X-Custom": "kept" },
        }),
      ],
    });
    const results = await fire(engine);
    expect(results[0].actionDetails[0].result).toMatchObject({ dispatched: true, statusCode: 200 });
    const headers = new Headers((fetchFn.mock.calls[0] as any[])[1].headers);
    expect(headers.get("host")).toBeNull();
    expect(headers.get("content-length")).toBeNull();
    expect(headers.get("x-custom")).toBe("kept");
    expect((fetchFn.mock.calls[0] as any[])[1].signal).toBeTruthy();
    expect((fetchFn.mock.calls[0] as any[])[1].redirect).toBe("manual");
  });

  it("operator opt-in permits a trusted internal receiver", async () => {
    const fetchFn = vi.fn(async () => new Response("ok", { status: 200 }));
    const engine = createAutomationEngine({
      ...stores(),
      fetchFn: fetchFn as any,
      outbound: { allowHttp: true, allowPrivateHosts: true },
      initialRules: [webhookRule("r1", "http://127.0.0.1:9999/hook")],
    });
    const results = await fire(engine);
    expect(results[0].actionDetails[0].result.dispatched).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("plugin registration returns 400 for a blocked webhook_post target", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    const app = createApp({
      adapter: createDrizzleAdapter(db, { dialect: "sqlite" }),
      plugins: [createAutomationPlugin({ public: true, tenancy: { mode: "single" }, ...stores() })],
    });
    const api = app.defineApi({});
    const res = await api.request("/automations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(webhookRule("bad", "https://169.254.169.254/latest/meta-data/")),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).code).toBe("OUTBOUND_URL_BLOCKED");
  });
});
