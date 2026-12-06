import type { Context } from "hono";

/** Client IP from standard proxy headers, or null when none is present. */
export const getClientIp = (c: Context): string | null => {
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
