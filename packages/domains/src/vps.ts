/**
 * Generic VPS host adapter — Nginx, Dokploy/Traefik, Caddy, or any
 * reverse proxy that routes every host to the app.
 *
 * Honocube owns the tenant mapping and the approval answer
 * (`GET /domains/host-check`, secret-gated); the proxy owns routing
 * and SSL. This adapter therefore provisions nothing on the server:
 * `add` returns the DNS instructions for the tenant, `verify` checks
 * ownership through the developer's DNS provider port when supplied
 * (honest pending otherwise), and `remove` is a no-op because a
 * catch-all proxy stops resolving the tenant as soon as the mapping
 * is gone. Recipes for Nginx/certbot, Dokploy and Caddy on-demand
 * TLS live in the multi-tenancy guide.
 */
import type {
  DnsProviderPort,
  DomainHostAdapter,
  DomainHostResult,
  DomainMapping,
  DnsRecordInstruction,
} from "@honocube/contracts";

export interface VpsDomainHostOptions {
  /**
   * Where tenant DNS points: an IP address (A record) or a hostname
   * (CNAME record) of the VPS / load balancer.
   */
  target: string;
  /** Optional DNS ownership check; without it verify stays pending. */
  verifyDns?: DnsProviderPort;
}

const isIp = (value: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(value) || value.includes(":");

export function createVpsDomainHost(options: VpsDomainHostOptions): DomainHostAdapter {
  if (!options?.target) throw new Error("createVpsDomainHost: target (VPS IP or hostname) is required.");
  const target = options.target.trim();

  const dnsRecords = (mapping: DomainMapping, valid = false): DnsRecordInstruction[] => [
    {
      type: isIp(target) ? "A" : "CNAME",
      name: mapping.domain,
      value: target,
      status: valid ? "valid" : "pending",
      description: "Point your domain at the server (reverse proxy routes by host).",
    },
    {
      type: "TXT",
      name: `_honocube-challenge.${mapping.domain}`,
      value: mapping.verificationToken,
      status: valid ? "valid" : "pending",
      description: "Validates domain ownership before activation.",
    },
  ];

  const status = async (mapping: DomainMapping): Promise<DomainHostResult> => ({
    status: mapping.status === "active" || mapping.status === "verified" ? "active" : mapping.status === "failed" ? "failed" : "pending",
    sslStatus: mapping.sslStatus,
    dnsRecords: dnsRecords(mapping, mapping.status === "active"),
  });

  return {
    name: "vps",
    async add(mapping) {
      return { status: "pending", sslStatus: "provisioning", dnsRecords: dnsRecords(mapping) };
    },
    async remove() {
      // Catch-all proxy: deleting the mapping is the whole teardown.
    },
    async verify(mapping) {
      if (!options.verifyDns) {
        return {
          status: "pending",
          sslStatus: "provisioning",
          dnsRecords: dnsRecords(mapping),
          error: "DNS verification requires a provider. Pass createVpsDomainHost({ verifyDns }).",
        };
      }
      const result = await options.verifyDns(mapping.domain, mapping.verificationToken, mapping.type);
      return result.verified
        ? { status: "active", sslStatus: "active", dnsRecords: dnsRecords(mapping, true) }
        : { status: "failed", sslStatus: "failed", dnsRecords: dnsRecords(mapping), error: result.error };
    },
    status,
  };
}
