import type { Context } from "hono";

/**
 * Whether forwarded headers may be trusted for this app. Default false:
 * `x-forwarded-host` / `x-forwarded-for` / `cf-connecting-ip` /
 * `x-real-ip` are attacker-controlled on any deployment that does not
 * strip them at a trusted proxy, so honouring them unconditionally is
 * tenant spoofing (H1) and rate-limit/audit-IP forgery. Set
 * `tenancy: { trustProxy: true }` (or top-level `trustProxy: true`)
 * only behind a proxy that overwrites these headers.
 */
export const isTrustProxy = (globalConfig: any): boolean =>
  globalConfig?.tenancy?.trustProxy ?? globalConfig?.trustProxy ?? false;

/**
 * Client IP from standard proxy headers — only when `trustProxy` is
 * enabled. Otherwise null: the kernel has no portable direct-connection
 * address, and a spoofable header is worse than no IP.
 */
export const getClientIp = (
  c: Context,
  options?: { trustProxy?: boolean }
): string | null => {
  if (!options?.trustProxy) return null;
  return (
    c.req.header("cf-connecting-ip") ??
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ??
    c.req.header("x-real-ip") ??
    null
  );
};

/** User-Agent header, or null when none is present. */
export const getUserAgent = (c: Context): string | null => {
  return c.req.header("user-agent") ?? null;
};
