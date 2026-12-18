/**
 * Pure domain normalization/validation (P0.1 / C1). Zero dependencies.
 *
 * One canonical form is the uniqueness key everywhere: trimmed,
 * lower-cased, trailing dot stripped, IDNA/punycode via the WHATWG URL
 * parser — so `Victim.Example.COM.`, `victim.example.com` and the
 * Unicode/punycode spellings of the same name collide instead of
 * registering as distinct mappings.
 */
import { DomainError } from "@honocube/contracts";

const LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Normalizes and validates a registrable domain name. Throws
 * DomainError `DOMAIN_INVALID` for anything that is not a plain FQDN:
 * schemes/paths/ports/userinfo, wildcards, spaces, underscores, empty or
 * over-long labels, leading/trailing hyphens, single labels, IP
 * literals, and all-numeric TLDs.
 */
export function normalizeDomain(input: string): string {
  const invalid = (why: string): DomainError =>
    new DomainError("DOMAIN_INVALID", `Invalid domain '${String(input)}': ${why}.`);

  if (typeof input !== "string") throw invalid("domain must be a string");
  const raw = input.trim().replace(/\.$/, "");
  if (!raw) throw invalid("domain is required");
  if (/[\s/*@:?#[\]\\]/.test(raw) || raw.includes("://")) {
    throw invalid("expected a bare domain name, without scheme, port, path or wildcard");
  }
  // IDNA canonicalisation: Unicode names become their punycode form.
  let hostname: string;
  try {
    hostname = new URL(`https://${raw}`).hostname.replace(/\.$/, "").toLowerCase();
  } catch {
    throw invalid("not a parseable domain name");
  }
  if (!hostname || hostname.length > 253) throw invalid("domain is empty or too long");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname) || hostname.includes(":")) {
    throw invalid("IP literals cannot be registered as domains");
  }
  const labels = hostname.split(".");
  if (labels.length < 2) throw invalid("a fully-qualified domain name is required");
  for (const label of labels) {
    if (!LABEL_PATTERN.test(label)) {
      throw invalid(`label '${label}' must be 1-63 letters/digits/hyphens, not starting or ending with a hyphen`);
    }
  }
  const tld = labels[labels.length - 1] as string;
  if (/^\d+$/.test(tld)) throw invalid("top-level label must not be all numeric");
  return hostname;
}

/**
 * Normalizes a request Host header for lookup: strips the port,
 * trailing dot and case, canonicalises IDNA. Returns null for anything
 * that is not a plausible host — resolution then fails closed (no
 * tenant) instead of throwing on attacker-controlled headers.
 */
export function normalizeHost(rawHost: string): string | null {
  if (!rawHost || typeof rawHost !== "string") return null;
  let host = rawHost.trim().toLowerCase();
  // Host headers may carry a port; IPv6 literals are never tenant domains.
  if (host.startsWith("[")) return null;
  const colon = host.indexOf(":");
  if (colon >= 0) host = host.slice(0, colon);
  host = host.replace(/\.$/, "");
  if (!host) return null;
  try {
    return normalizeDomain(host);
  } catch {
    // Single-label hosts (e.g. "localhost") are legitimate request
    // hosts even though they cannot be registered; surface them so the
    // caller can classify them as root/unknown rather than a tenant.
    return LABEL_PATTERN.test(host) ? host : null;
  }
}

/**
 * The single label under `rootDomain`, or null when `domain` is not
 * exactly one label beneath the root. Only this shape may be derived as
 * a system-managed `subdomain`; everything else is a custom domain that
 * must prove DNS ownership.
 */
export function singleLabelUnderRoot(domain: string, rootDomain: string): string | null {
  const suffix = `.${rootDomain}`;
  if (!domain.endsWith(suffix)) return null;
  const label = domain.slice(0, -suffix.length);
  return label && !label.includes(".") ? label : null;
}

export function isUnderRoot(domain: string, rootDomain: string): boolean {
  return domain === rootDomain || domain.endsWith(`.${rootDomain}`);
}
