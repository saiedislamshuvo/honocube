/**
 * Cloudflare for SaaS host adapter — Custom Hostnames API.
 *
 * Developer hosts the app on Workers + D1 (or anywhere), enables
 * Cloudflare for SaaS on their zone, and passes this adapter to
 * `createDomainsPlugin({ hostAdapter })`. Tenant adds a custom
 * domain in the same UI/API as every other host; this adapter creates
 * the custom hostname, Cloudflare handles DNS validation + SSL, and
 * Honocube resolves host -> tenant (membership still authorizes).
 *
 * No vendor SDK: plain fetch, injectable for tests. The API token is
 * the developer's secret — pass it from env/secret storage, never
 * store it on a mapping or return it from a route.
 */
import type {
  DomainHostAdapter,
  DomainHostResult,
  DomainMapping,
  DnsRecordInstruction,
  SslStatus,
} from "@honocube/contracts";

export interface CloudflareDomainHostOptions {
  /** Zone with Cloudflare for SaaS enabled (the developer's root zone). */
  zoneId: string;
  /** API token with Zone > SSL and Certificates > Edit on that zone. */
  apiToken: string;
  /**
   * Fallback origin hostname customers CNAME to (the SaaS fallback
   * origin), shown in DNS instructions. Optional.
   */
  fallbackOrigin?: string;
  /** Injectable fetch (tests, Workers bindings). Default: global fetch. */
  fetch?: typeof fetch;
  /** API base override (tests). Default: https://api.cloudflare.com/client/v4 */
  apiBase?: string;
  /** SSL validation method. Default "http". */
  sslMethod?: "http" | "txt" | "email";
}

interface CfCustomHostname {
  id: string;
  hostname: string;
  status?: string;
  ssl?: {
    status?: string;
    validation_records?: Array<{ txt_name?: string; txt_value?: string; http_url?: string; http_body?: string }>;
  };
  ownership_verification?: { type?: string; name?: string; value?: string };
  verification_errors?: string[];
}

const mapStatus = (cf: CfCustomHostname): DomainHostResult["status"] => {
  if (cf.status === "active" && (cf.ssl?.status === "active" || cf.ssl?.status === undefined)) return "active";
  if (cf.status === "blocked" || cf.status === "deleted" || cf.ssl?.status === "validation_timed_out") return "failed";
  return "pending";
};

const mapSsl = (cf: CfCustomHostname): SslStatus =>
  cf.ssl?.status === "active" ? "active" : cf.ssl?.status === "validation_timed_out" ? "failed" : "provisioning";

export function createCloudflareDomainHost(options: CloudflareDomainHostOptions): DomainHostAdapter {
  if (!options?.zoneId || !options?.apiToken) {
    throw new Error("createCloudflareDomainHost: zoneId and apiToken are required.");
  }
  const doFetch = options.fetch ?? globalThis.fetch;
  if (typeof doFetch !== "function") throw new Error("createCloudflareDomainHost: fetch is required.");
  const base = (options.apiBase ?? "https://api.cloudflare.com/client/v4").replace(/\/$/, "");
  const collection = `${base}/zones/${encodeURIComponent(options.zoneId)}/custom_hostnames`;

  const call = async (method: string, url: string, body?: unknown): Promise<any> => {
    const res = await doFetch(url, {
      method,
      headers: {
        authorization: `Bearer ${options.apiToken}`,
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload: any = await res.json().catch(() => ({}));
    if (!res.ok || payload?.success === false) {
      const detail = payload?.errors?.map((e: any) => e?.message).filter(Boolean).join("; ");
      throw new Error(`Cloudflare custom hostname ${method} failed (${res.status})${detail ? `: ${detail}` : ""}`);
    }
    return payload?.result;
  };

  const dnsRecords = (mapping: DomainMapping, cf: CfCustomHostname): DnsRecordInstruction[] => {
    const records: DnsRecordInstruction[] = [];
    if (options.fallbackOrigin) {
      records.push({
        type: "CNAME",
        name: mapping.domain,
        value: options.fallbackOrigin,
        status: cf.status === "active" ? "valid" : "pending",
        description: "Point your domain at the platform (Cloudflare for SaaS fallback origin).",
      });
    }
    const own = cf.ownership_verification;
    if (own?.name && own?.value) {
      records.push({
        type: "TXT",
        name: own.name,
        value: own.value,
        status: cf.status === "active" ? "valid" : "pending",
        description: "Cloudflare domain ownership verification.",
      });
    }
    for (const record of cf.ssl?.validation_records ?? []) {
      if (record.txt_name && record.txt_value) {
        records.push({
          type: "TXT",
          name: record.txt_name,
          value: record.txt_value,
          status: cf.ssl?.status === "active" ? "valid" : "pending",
          description: "Cloudflare SSL certificate validation.",
        });
      }
    }
    return records.length ? records : mapping.dnsRecords;
  };

  const toResult = (mapping: DomainMapping, cf: CfCustomHostname): DomainHostResult => ({
    status: mapStatus(cf),
    providerId: cf.id,
    sslStatus: mapSsl(cf),
    dnsRecords: dnsRecords(mapping, cf),
    error: cf.verification_errors?.length ? cf.verification_errors.join("; ") : undefined,
  });

  const find = async (mapping: DomainMapping): Promise<CfCustomHostname | undefined> => {
    if (mapping.hostId) {
      try {
        return await call("GET", `${collection}/${encodeURIComponent(mapping.hostId)}`);
      } catch (error: any) {
        if (!/\(404\)/.test(String(error?.message))) throw error;
      }
    }
    const list = await call("GET", `${collection}?hostname=${encodeURIComponent(mapping.domain)}`);
    return Array.isArray(list) ? list.find((h) => h.hostname === mapping.domain) : undefined;
  };

  const status = async (mapping: DomainMapping): Promise<DomainHostResult> => {
    const cf = await find(mapping);
    if (!cf) return { status: "pending", sslStatus: "provisioning", error: "Custom hostname not created yet." };
    return toResult(mapping, cf);
  };

  return {
    name: "cloudflare",
    async add(mapping) {
      const existing = await find(mapping);
      if (existing) return toResult(mapping, existing);
      const cf = await call("POST", collection, {
        hostname: mapping.domain,
        ssl: {
          method: options.sslMethod ?? "http",
          type: "dv",
          settings: { min_tls_version: "1.2" },
        },
      });
      return toResult(mapping, cf);
    },
    async remove(mapping) {
      const cf = await find(mapping);
      if (!cf) return;
      await call("DELETE", `${collection}/${encodeURIComponent(cf.id)}`);
    },
    verify: status,
    status,
  };
}
