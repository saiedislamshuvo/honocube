import { describe, it, expect, vi } from "vitest";
import {
  validateOutboundUrl,
  assertOutboundUrl,
  isPrivateOrReservedIp,
  guardedFetch,
  OutboundUrlError,
} from "../src/outbound-url.js";

const blocked = (url: string, options?: any) => {
  try {
    validateOutboundUrl(url, options);
    return null;
  } catch (err: any) {
    expect(err).toBeInstanceOf(OutboundUrlError);
    return err.reason as string;
  }
};

describe("outbound URL guard (C3)", () => {
  it("allows public https and rejects http/other schemes by default", () => {
    expect(validateOutboundUrl("https://hooks.example.com/a").hostname).toBe("hooks.example.com");
    expect(blocked("http://hooks.example.com/a")).toBe("SCHEME_NOT_ALLOWED");
    expect(validateOutboundUrl("http://hooks.example.com/a", { allowHttp: true }).protocol).toBe("http:");
    expect(blocked("file:///etc/passwd")).toBe("SCHEME_NOT_ALLOWED");
    expect(blocked("gopher://example.com/")).toBe("SCHEME_NOT_ALLOWED");
    expect(blocked("not a url")).toBe("INVALID_URL");
    expect(blocked("https://user:pass@hooks.example.com/")).toBe("CREDENTIALS_NOT_ALLOWED");
  });

  it("denies private/reserved/loopback/link-local/metadata IPv4 literals", () => {
    for (const ip of [
      "127.0.0.1", "127.5.0.9", "10.0.0.5", "172.16.0.1", "172.31.255.255",
      "192.168.1.1", "169.254.169.254", "169.254.170.2", "100.64.0.1",
      "0.0.0.0", "0.1.2.3", "192.0.2.1", "198.51.100.1", "203.0.113.1",
      "198.18.0.1", "224.0.0.1", "240.0.0.1", "255.255.255.255",
    ]) {
      expect(blocked(`https://${ip}/`), ip).toBe("PRIVATE_HOST");
      expect(isPrivateOrReservedIp(ip), ip).toBe(true);
    }
    // Non-canonical spellings canonicalise through the URL parser.
    expect(blocked("https://0x7f000001/")).toBe("PRIVATE_HOST");
    expect(blocked("https://2130706433/")).toBe("PRIVATE_HOST");
    expect(blocked("https://0177.0.0.1/")).toBe("PRIVATE_HOST");
    expect(blocked("https://127.1/")).toBe("PRIVATE_HOST");
    expect(isPrivateOrReservedIp("8.8.8.8")).toBe(false);
    expect(validateOutboundUrl("https://8.8.8.8/hook").hostname).toBe("8.8.8.8");
  });

  it("denies private/reserved IPv6 literals incl. mapped/NAT64 forms", () => {
    for (const ip of [
      "::1", "::", "fe80::1", "fd00::1", "fc00::1", "ff02::1",
      "2001:db8::1", "::ffff:127.0.0.1", "::ffff:7f00:1",
      "64:ff9b::a9fe:a9fe", // NAT64 embedding 169.254.169.254
      "2002:7f00:1::1", // 6to4 embedding 127.0.0.1
    ]) {
      expect(blocked(`https://[${ip}]/`), ip).toBe("PRIVATE_HOST");
      expect(isPrivateOrReservedIp(ip), ip).toBe(true);
    }
    expect(isPrivateOrReservedIp("2606:4700:4700::1111")).toBe(false);
    expect(validateOutboundUrl("https://[2606:4700:4700::1111]/hook")).toBeTruthy();
  });

  it("denies local/internal names; allowPrivateHosts is the explicit opt-in", () => {
    for (const host of ["localhost", "app.localhost", "printer.local", "svc.internal", "metadata.google.internal"]) {
      expect(blocked(`https://${host}/`), host).toBe("PRIVATE_HOST");
    }
    expect(validateOutboundUrl("http://localhost:3000/hook", { allowHttp: true, allowPrivateHosts: true })).toBeTruthy();
    expect(validateOutboundUrl("https://127.0.0.1/hook", { allowPrivateHosts: true })).toBeTruthy();
  });

  it("enforces the host allowlist (exact and *.suffix)", () => {
    const options = { allowedHosts: ["hooks.example.com", "*.partner.test"] };
    expect(validateOutboundUrl("https://hooks.example.com/a", options)).toBeTruthy();
    expect(validateOutboundUrl("https://a.b.partner.test/a", options)).toBeTruthy();
    expect(blocked("https://evil.example.com/a", options)).toBe("HOST_NOT_ALLOWED");
    expect(blocked("https://partner.test/a", options)).toBe("HOST_NOT_ALLOWED");
    expect(blocked("https://notpartner.test/a", options)).toBe("HOST_NOT_ALLOWED");
    // Allowlisting does not by itself permit private addresses.
    expect(blocked("https://127.0.0.1/a", { allowedHosts: ["127.0.0.1"] })).toBe("PRIVATE_HOST");
  });

  it("checks every DNS answer through the resolveHost port and fails closed", async () => {
    await expect(
      assertOutboundUrl("https://hooks.example.com/", { resolveHost: async () => ["93.184.216.34"] })
    ).resolves.toBeTruthy();
    await expect(
      assertOutboundUrl("https://hooks.example.com/", { resolveHost: async () => ["93.184.216.34", "10.0.0.1"] })
    ).rejects.toMatchObject({ reason: "PRIVATE_RESOLVED_ADDRESS" });
    await expect(
      assertOutboundUrl("https://hooks.example.com/", { resolveHost: async () => ["::ffff:169.254.169.254"] })
    ).rejects.toMatchObject({ reason: "PRIVATE_RESOLVED_ADDRESS" });
    await expect(
      assertOutboundUrl("https://hooks.example.com/", { resolveHost: async () => [] })
    ).rejects.toMatchObject({ reason: "DNS_RESOLUTION_FAILED" });
    await expect(
      assertOutboundUrl("https://hooks.example.com/", {
        resolveHost: async () => { throw new Error("NXDOMAIN"); },
      })
    ).rejects.toMatchObject({ reason: "DNS_RESOLUTION_FAILED" });
  });

  it("guardedFetch never fetches a blocked URL", async () => {
    const fetchFn = vi.fn(async () => new Response("secret"));
    await expect(
      guardedFetch("https://169.254.169.254/latest/meta-data/", { method: "POST" }, { fetchFn: fetchFn as any })
    ).rejects.toMatchObject({ reason: "PRIVATE_HOST" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("guardedFetch re-validates redirects and strips credentials cross-origin", async () => {
    const seen: Array<{ url: string; headers: Headers }> = [];
    const fetchFn = vi.fn(async (url: string, init: any) => {
      seen.push({ url, headers: new Headers(init.headers) });
      if (seen.length === 1) {
        return new Response(null, { status: 307, headers: { location: "https://other.example.net/hook" } });
      }
      return new Response("done", { status: 200 });
    });
    const result = await guardedFetch(
      "https://hooks.example.com/a",
      { method: "POST", headers: { authorization: "Bearer x", "x-honocube-signature": "sig" }, body: "{}" },
      { fetchFn: fetchFn as any }
    );
    expect(result.bodyText).toBe("done");
    expect(seen[1]?.headers.get("authorization")).toBeNull();
    expect(seen[1]?.headers.get("x-honocube-signature")).toBeNull();

    // Redirect into the metadata address is blocked before fetching it.
    const evilFetch = vi.fn(async () =>
      new Response(null, { status: 302, headers: { location: "https://169.254.169.254/" } })
    );
    await expect(
      guardedFetch("https://hooks.example.com/a", { method: "POST", body: "{}" }, { fetchFn: evilFetch as any })
    ).rejects.toMatchObject({ reason: "PRIVATE_HOST" });
    expect(evilFetch).toHaveBeenCalledTimes(1);
  });

  it("guardedFetch caps the response body and enforces the timeout", async () => {
    const bigFetch = vi.fn(async () => new Response("x".repeat(100_000), { status: 200 }));
    const capped = await guardedFetch(
      "https://hooks.example.com/a",
      { method: "POST", body: "{}" },
      { fetchFn: bigFetch as any, maxResponseBodyBytes: 100 }
    );
    expect(capped.bodyText).toHaveLength(100);
    expect(capped.bodyTruncated).toBe(true);

    const hangingFetch = vi.fn((_url: string, init: any) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason));
      })
    );
    await expect(
      guardedFetch(
        "https://hooks.example.com/a",
        { method: "POST", body: "{}" },
        { fetchFn: hangingFetch as any, timeoutMs: 20 }
      )
    ).rejects.toThrow(/timed out/);
  });
});
