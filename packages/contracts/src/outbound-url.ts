/**
 * Outbound URL guard — the one SSRF egress policy shared by webhook
 * dispatch and automation `webhook_post`, so the two surfaces cannot drift
 * (P0.1 / C3). Zero dependencies, zero state.
 *
 * Default policy (fail-closed):
 * - `https:` only (`allowHttp` is an explicit operator opt-in).
 * - Literal private / reserved / loopback / link-local / multicast /
 *   documentation / CGNAT / metadata IP addresses are denied, IPv4 and
 *   IPv6 (including IPv4-mapped and NAT64-embedded forms). Non-canonical
 *   IPv4 spellings (`0x7f000001`, `2130706433`, `0177.0.0.1`) are
 *   canonicalised by the WHATWG URL parser before the check.
 * - `localhost`, `*.localhost`, `*.local`, `*.internal` and the cloud
 *   metadata hostname are denied by name.
 * - URLs carrying credentials (`https://user:pass@host/`) are denied.
 * - When `allowedHosts` is non-empty the hostname must match an entry
 *   (exact, or `*.suffix` for any subdomain of `suffix`).
 * - When a `resolveHost` port is injected, every resolved address is
 *   checked with the same IP policy and resolution failure denies.
 *
 * Residual risk, stated honestly: without a resolver port the guard can
 * only judge the literal hostname — a public name that resolves (or
 * rebinds) to a private address is not visible to it. Even with
 * `resolveHost`, `fetch` re-resolves at connect time, so there is a
 * DNS-rebinding TOCTOU window; on Cloudflare Workers there is no DNS
 * pinning available to close it. `allowedHosts` is therefore the strong
 * mode: pin egress to hostnames the operator controls. `allowPrivateHosts`
 * disables the private/reserved checks entirely and exists only as an
 * explicit development / trusted-internal-network opt-in — never expose
 * it to tenant-controlled input.
 */

export type OutboundUrlBlockReason =
  | "INVALID_URL"
  | "SCHEME_NOT_ALLOWED"
  | "CREDENTIALS_NOT_ALLOWED"
  | "HOST_NOT_ALLOWED"
  | "PRIVATE_HOST"
  | "PRIVATE_RESOLVED_ADDRESS"
  | "DNS_RESOLUTION_FAILED"
  | "TOO_MANY_REDIRECTS";

export class OutboundUrlError extends Error {
  readonly code = "OUTBOUND_URL_BLOCKED";
  readonly reason: OutboundUrlBlockReason;
  readonly statusCode = 400;

  constructor(reason: OutboundUrlBlockReason, message: string) {
    super(message);
    this.name = "OutboundUrlError";
    this.reason = reason;
  }
}

export interface OutboundUrlOptions {
  /** Permit plain `http:` destinations. Default: false (https only). */
  allowHttp?: boolean;
  /**
   * Host allowlist. When non-empty, only matching hostnames may be
   * contacted. Entries are exact hostnames or `*.suffix` wildcards.
   * Matching is case-insensitive and ignores a trailing dot. An
   * allowlisted host is still subject to the private-IP checks unless
   * `allowPrivateHosts` is also set.
   */
  allowedHosts?: string[];
  /**
   * Explicit operator opt-in: permit private/reserved/loopback
   * destinations (development, trusted internal receivers). Default:
   * false. Never derive this from tenant-controlled input.
   */
  allowPrivateHosts?: boolean;
  /**
   * DNS resolution port for rebinding defence where the platform allows
   * it (e.g. Node `dns.promises.lookup(host, { all: true })` mapped to
   * address strings). Every returned address must pass the IP policy;
   * an empty result or a thrown error denies the request. See the
   * residual-risk note at the top of this file.
   */
  resolveHost?: (hostname: string) => Promise<string[]> | string[];
  /** Per-request timeout in milliseconds. Default: 10_000. */
  timeoutMs?: number;
  /** Maximum response-body bytes read/stored. Default: 8_192. */
  maxResponseBodyBytes?: number;
  /** Redirects followed, each re-validated. Default: 3. 0 rejects. */
  maxRedirects?: number;
}

export const DEFAULT_OUTBOUND_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_RESPONSE_BODY_BYTES = 8_192;
export const DEFAULT_MAX_REDIRECTS = 3;

/** Parses a dotted-quad IPv4 literal; returns octets or null. */
function parseIpv4(host: string): number[] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function isPrivateIpv4(octets: number[]): boolean {
  const [a, b, c] = octets as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 "this host"
  if (a === 10) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local, incl. 169.254.169.254 metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF special
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay (deprecated)
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

/** Expands an IPv6 literal to eight 16-bit groups; null when malformed. */
function parseIpv6(host: string): number[] | null {
  let input = host;
  // Embedded dotted-quad tail, e.g. ::ffff:127.0.0.1
  const lastColon = input.lastIndexOf(":");
  if (lastColon >= 0 && input.includes(".")) {
    const v4 = parseIpv4(input.slice(lastColon + 1));
    if (!v4) return null;
    const hi = ((v4[0] as number) << 8) | (v4[1] as number);
    const lo = ((v4[2] as number) << 8) | (v4[3] as number);
    input = `${input.slice(0, lastColon)}:${hi.toString(16)}:${lo.toString(16)}`;
  }
  const halves = input.split("::");
  if (halves.length > 2) return null;
  const parseHalf = (half: string): number[] | null => {
    if (half === "") return [];
    const groups: number[] = [];
    for (const part of half.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
      groups.push(parseInt(part, 16));
    }
    return groups;
  };
  const left = parseHalf(halves[0] as string);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parseHalf(halves[1] as string);
  if (!right || left.length + right.length > 7) return null;
  return [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
}

function isPrivateIpv6(groups: number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number, number, number, number, number, number, number, number,
  ];
  const embeddedV4 = (): number[] => [g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff];
  if (groups.every((g) => g === 0)) return true; // :: unspecified
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
    return true; // ::1 loopback
  }
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && (g5 === 0xffff || g5 === 0)) {
    return isPrivateIpv4(embeddedV4());
  }
  // NAT64 64:ff9b::/96 and local-use 64:ff9b:1::/48 embed an IPv4 address.
  if (g0 === 0x64 && g1 === 0xff9b) return isPrivateIpv4(embeddedV4());
  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation
  if (g0 === 0x2001 && g1 === 0x0000) return true; // Teredo (embeds IPv4)
  if (g0 === 0x2002) return isPrivateIpv4([g1 >> 8, g1 & 0xff, g2 >> 8, g2 & 0xff]); // 6to4
  if (g0 === 0x0100 && (g1 & 0xffc0) === 0) return true; // 100::/64 discard-only (approx.)
  return false;
}

/**
 * True when `host` is an IP literal (v4 or v6, brackets optional) in a
 * private/reserved/loopback/link-local/metadata range. Non-IP hostnames
 * return false — name-based denial lives in `validateOutboundUrl`.
 */
export function isPrivateOrReservedIp(host: string): boolean {
  const clean = host.trim().replace(/^\[/, "").replace(/\]$/, "").replace(/\.$/, "");
  const v4 = parseIpv4(clean);
  if (v4) return isPrivateIpv4(v4);
  if (clean.includes(":")) {
    const v6 = parseIpv6(clean);
    // A colon-bearing host that does not parse as IPv6 is not a valid
    // destination at all; treat it as blocked rather than public.
    return v6 ? isPrivateIpv6(v6) : true;
  }
  return false;
}

function isIpLiteral(host: string): boolean {
  return parseIpv4(host) !== null || host.includes(":");
}

const BLOCKED_HOSTNAMES = new Set(["localhost", "metadata.google.internal"]);

function isBlockedHostname(hostname: string): boolean {
  return (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  );
}

function normalizeHostForMatch(hostname: string): string {
  return hostname.toLowerCase().replace(/\.$/, "").replace(/^\[/, "").replace(/\]$/, "");
}

function matchesAllowlist(hostname: string, allowedHosts: string[]): boolean {
  return allowedHosts.some((entry) => {
    const pattern = normalizeHostForMatch(String(entry).trim());
    if (!pattern) return false;
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(1); // ".example.com"
      return hostname.length > suffix.length && hostname.endsWith(suffix);
    }
    return hostname === pattern;
  });
}

/**
 * Synchronous validation: scheme, credentials, allowlist, literal-IP and
 * blocked-name policy. Returns the parsed URL. Throws OutboundUrlError.
 * Use `assertOutboundUrl` when a `resolveHost` port is configured.
 */
export function validateOutboundUrl(
  rawUrl: string,
  options: OutboundUrlOptions = {}
): URL {
  let url: URL;
  try {
    url = new URL(String(rawUrl));
  } catch {
    throw new OutboundUrlError("INVALID_URL", `Outbound URL is not a valid URL: ${String(rawUrl)}`);
  }
  const schemeOk = url.protocol === "https:" || (options.allowHttp === true && url.protocol === "http:");
  if (!schemeOk) {
    throw new OutboundUrlError(
      "SCHEME_NOT_ALLOWED",
      `Outbound URL scheme '${url.protocol}' is not allowed${options.allowHttp ? "" : " (https only; set allowHttp to permit http)"}.`
    );
  }
  if (url.username || url.password) {
    throw new OutboundUrlError("CREDENTIALS_NOT_ALLOWED", "Outbound URLs must not carry credentials.");
  }
  const hostname = normalizeHostForMatch(url.hostname);
  if (!hostname) {
    throw new OutboundUrlError("INVALID_URL", "Outbound URL has no host.");
  }
  if (options.allowedHosts && options.allowedHosts.length > 0 && !matchesAllowlist(hostname, options.allowedHosts)) {
    throw new OutboundUrlError("HOST_NOT_ALLOWED", `Outbound host '${hostname}' is not in the configured allowlist.`);
  }
  if (!options.allowPrivateHosts) {
    if (isIpLiteral(hostname) && isPrivateOrReservedIp(hostname)) {
      throw new OutboundUrlError("PRIVATE_HOST", `Outbound host '${hostname}' is a private or reserved address.`);
    }
    if (!isIpLiteral(hostname) && isBlockedHostname(hostname)) {
      throw new OutboundUrlError("PRIVATE_HOST", `Outbound host '${hostname}' is a local or internal name.`);
    }
  }
  return url;
}

/**
 * Full validation including the injected DNS resolver port. When
 * `resolveHost` is set and the host is a name, every resolved address
 * must be public (unless `allowPrivateHosts`); failure denies.
 */
export async function assertOutboundUrl(
  rawUrl: string,
  options: OutboundUrlOptions = {}
): Promise<URL> {
  const url = validateOutboundUrl(rawUrl, options);
  const hostname = normalizeHostForMatch(url.hostname);
  if (options.resolveHost && !options.allowPrivateHosts && !isIpLiteral(hostname)) {
    let addresses: string[];
    try {
      addresses = await options.resolveHost(hostname);
    } catch (err: any) {
      throw new OutboundUrlError(
        "DNS_RESOLUTION_FAILED",
        `Outbound host '${hostname}' could not be resolved: ${err?.message ?? String(err)}`
      );
    }
    if (!addresses || addresses.length === 0) {
      throw new OutboundUrlError("DNS_RESOLUTION_FAILED", `Outbound host '${hostname}' resolved to no addresses.`);
    }
    for (const address of addresses) {
      // A resolver answer that is not a parseable public IP literal
      // fails closed rather than slipping past the range checks.
      if (!isIpLiteral(String(address).trim()) || isPrivateOrReservedIp(String(address))) {
        throw new OutboundUrlError(
          "PRIVATE_RESOLVED_ADDRESS",
          `Outbound host '${hostname}' resolves to private or reserved address '${address}'.`
        );
      }
    }
  }
  return url;
}

export interface GuardedFetchResult {
  response: Response;
  /** Final URL after any re-validated redirects. */
  url: string;
  /** Response body, capped at `maxResponseBodyBytes`. Never unbounded. */
  bodyText: string;
  bodyTruncated: boolean;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
/** Headers stripped when a redirect crosses origins. */
const CROSS_ORIGIN_STRIP_HEADERS = ["authorization", "cookie", "x-honocube-signature"];

/**
 * Reads at most `maxBytes` of a response body and cancels the rest, so a
 * hostile or broken receiver cannot exhaust memory or smuggle a large
 * body into delivery logs.
 */
export async function readResponseBodyCapped(
  response: Response,
  maxBytes: number
): Promise<{ text: string; truncated: boolean }> {
  const cap = Math.max(0, Math.floor(maxBytes));
  const body: any = (response as any).body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncated = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        if (total + chunk.byteLength > cap) {
          const keep = cap - total;
          if (keep > 0) chunks.push(chunk.subarray(0, keep));
          total = cap;
          truncated = true;
          try { await reader.cancel(); } catch { /* already closed */ }
          break;
        }
        chunks.push(chunk);
        total += chunk.byteLength;
      }
    } finally {
      try { reader.releaseLock(); } catch { /* noop */ }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { text: new TextDecoder().decode(merged), truncated };
  }
  // Fallback for fetch implementations without a readable stream: the
  // body is still capped before it is stored or returned.
  const text = await response.text();
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength <= cap) return { text, truncated: false };
  return { text: new TextDecoder().decode(bytes.subarray(0, cap)), truncated: true };
}

/**
 * The guarded dispatch path: validates the destination (and every
 * redirect hop) through the policy above, applies a timeout, follows at
 * most `maxRedirects` redirects manually, and caps the response body.
 * Throws OutboundUrlError before any fetch when the destination is
 * blocked — a blocked URL is never fetched.
 */
export async function guardedFetch(
  rawUrl: string,
  init: RequestInit,
  options: OutboundUrlOptions & { fetchFn?: typeof fetch } = {}
): Promise<GuardedFetchResult> {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  if (!fetchFn) throw new Error("No fetch implementation available");
  const timeoutMs = options.timeoutMs ?? DEFAULT_OUTBOUND_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  const maxBody = options.maxResponseBodyBytes ?? DEFAULT_MAX_RESPONSE_BODY_BYTES;

  let currentUrl = await assertOutboundUrl(rawUrl, options);
  let method = (init.method ?? "GET").toUpperCase();
  let body = init.body;
  let headers = new Headers(init.headers as any);

  for (let hop = 0; ; hop++) {
    const controller = new AbortController();
    const timer = timeoutMs > 0
      ? setTimeout(() => controller.abort(new Error(`Outbound request timed out after ${timeoutMs}ms`)), timeoutMs)
      : undefined;
    const callerSignal: AbortSignal | undefined = (init as any).signal ?? undefined;
    const onCallerAbort = () => controller.abort((callerSignal as any)?.reason);
    if (callerSignal) {
      if (callerSignal.aborted) controller.abort((callerSignal as any).reason);
      else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
    let response: Response;
    try {
      response = await fetchFn(currentUrl.toString(), {
        ...init,
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? undefined : body,
        redirect: "manual",
        signal: controller.signal,
      } as RequestInit);
    } catch (err) {
      if (timer) clearTimeout(timer);
      if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
      throw err;
    }

    const location = response.headers?.get?.("location");
    if (!REDIRECT_STATUSES.has(response.status) || !location) {
      try {
        const { text, truncated } = await readResponseBodyCapped(response, maxBody);
        return { response, url: currentUrl.toString(), bodyText: text, bodyTruncated: truncated };
      } finally {
        if (timer) clearTimeout(timer);
        if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
      }
    }
    if (timer) clearTimeout(timer);
    if (callerSignal) callerSignal.removeEventListener("abort", onCallerAbort);
    // Drain/cancel the redirect body so connections are not held open.
    try { await (response as any).body?.cancel?.(); } catch { /* noop */ }
    if (hop >= maxRedirects) {
      throw new OutboundUrlError(
        "TOO_MANY_REDIRECTS",
        `Outbound request exceeded ${maxRedirects} redirect(s); refusing to follow further.`
      );
    }
    const nextUrl = await assertOutboundUrl(new URL(location, currentUrl).toString(), options);
    if (nextUrl.origin !== currentUrl.origin) {
      const stripped = new Headers(headers);
      for (const name of CROSS_ORIGIN_STRIP_HEADERS) stripped.delete(name);
      headers = stripped;
    }
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
      method = "GET";
      body = undefined;
      const stripped = new Headers(headers);
      stripped.delete("content-type");
      stripped.delete("content-length");
      headers = stripped;
    }
    currentUrl = nextUrl;
  }
}
