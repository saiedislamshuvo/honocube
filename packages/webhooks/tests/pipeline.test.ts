import { describe, it, expect, vi } from "vitest";
import {
  signWebhookPayload,
  verifyWebhookSignature,
  isWebhookEventMatch,
  generateWebhookSecret,
} from "@honocube/contracts";
import {
  calculateRetryBackoff,
  dispatchSingleWebhook,
  toWebhookEndpointConfig,
  seedWebhookEndpoints,
} from "../src/pipeline.js";
import type { OutboxRecord } from "@honocube/contracts";

const sampleRecord = (): OutboxRecord => ({
  id: "ob1",
  resource: "orders",
  recordId: 7,
  event: "create",
  payload: { id: 7, total: 10 },
  status: "pending",
  attempts: 0,
  createdAt: new Date().toISOString(),
});

describe("webhook pipeline primitives", () => {
  it("signs and verifies payloads (HMAC-SHA256)", async () => {
    const sig = await signWebhookPayload({ hello: "world" }, "whsec_test");
    expect(sig).toMatch(/^t=\d+,v1=[0-9a-f]+$/);
    const ok = await verifyWebhookSignature({ hello: "world" }, sig, "whsec_test");
    expect(ok.valid).toBe(true);
    const bad = await verifyWebhookSignature({ hello: "tampered" }, sig, "whsec_test");
    expect(bad.valid).toBe(false);
  });

  it("matches event subscriptions and computes backoff", () => {
    expect(isWebhookEventMatch(["*"], "orders", "create")).toBe(true);
    expect(isWebhookEventMatch(["orders.*"], "orders", "create")).toBe(true);
    expect(isWebhookEventMatch(["orders.create"], "orders", "create")).toBe(true);
    expect(isWebhookEventMatch(["payments.create"], "orders", "create")).toBe(false);
    expect(calculateRetryBackoff(1)).toBeGreaterThanOrEqual(1000);
    expect(calculateRetryBackoff(3)).toBeGreaterThan(calculateRetryBackoff(1));
  });

  it("dispatchSingleWebhook posts signed payloads and reports failures honestly", async () => {
    const okFetch = vi.fn(async () => new Response("ok", { status: 200 }));
    const ok = await dispatchSingleWebhook(
      { url: "https://x.test/hook", secret: "s", disabled: false },
      sampleRecord(),
      { fetchFn: okFetch as any }
    );
    expect(ok.statusCode).toBe(200);
    expect(ok.error).toBeFalsy();
    const headers = new Headers((okFetch.mock.calls[0] as any[])[1].headers);
    expect(headers.get("X-Honocube-Signature")).toMatch(/^t=\d+,v1=/);

    const failFetch = vi.fn(async () => new Response("nope", { status: 500 }));
    const fail = await dispatchSingleWebhook(
      { url: "https://x.test/hook", secret: "s", disabled: false },
      sampleRecord(),
      { fetchFn: failFetch as any }
    );
    expect(fail.statusCode).toBe(500);

    const throwFetch = vi.fn(async () => {
      throw new Error("DNS resolution failed");
    });
    const err = await dispatchSingleWebhook(
      { url: "https://x.test/hook", secret: "s", disabled: false },
      sampleRecord(),
      { fetchFn: throwFetch as any }
    );
    expect(err.error).toContain("DNS resolution failed");
    expect(err.statusCode).toBeNull();
  });

  it("converts between registry and dispatch endpoint views", () => {
    const seeded = seedWebhookEndpoints([
      { url: "https://x.test/a", secret: "s1", events: ["orders.*"], disabled: false },
      { url: "https://x.test/b", secret: "s2" },
    ]);
    expect(seeded).toHaveLength(2);
    expect(seeded[0].id).toBe("wh_1");
    expect(seeded[0].enabled).toBe(true);
    expect(seeded[1].events).toEqual(["*"]);
    const cfg = toWebhookEndpointConfig(seeded[0]);
    expect(cfg.disabled).toBe(false);
    expect(cfg.events).toEqual(["orders.*"]);
  });

  it("generates secrets", () => {
    expect(generateWebhookSecret()).toMatch(/^whsec_[0-9a-f]+$/);
  });
});
