/**
 * Audit retention + export.
 *
 * Retention is explicit operator policy, never implicit: nothing is
 * deleted until you call `applyAuditRetention` (directly, or on a
 * schedule via `createAuditRetentionJob` + `defineSchedule` from
 * `@honocube/jobs`). Entries older than the cutoff are optionally
 * handed to your `archive` callback first (write them to object
 * storage/a file you own); only then are they deleted, scoped to
 * one tenant or — with the explicit system scope — all tenants.
 *
 * Export is the same entries as CSV/JSON (`auditEntriesToCsv`,
 * `GET /audit-logs/export?format=csv|json`), tenant-scoped like
 * every other audit read. Field diffs are preserved.
 */

import {
  defineJob,
  tenantScope,
  SYSTEM_TENANT_SCOPE,
  type AuditEntry,
  type AuditQueryFilter,
  type JobDefinition,
  type PluginTenantScope,
} from "@honocube/contracts";
import type { AuditLogStore } from "./store.js";

export interface AuditRetentionOptions {
  store: AuditLogStore;
  /** Tenant scope, or SYSTEM_TENANT_SCOPE for operator-wide retention. */
  scope: PluginTenantScope;
  /** Delete entries older than this many days. Or pass `before`. */
  olderThanDays?: number;
  /** Delete entries with timestamp before this instant. */
  before?: Date | string;
  /**
   * Called with the entries about to be deleted (newest first).
   * Throwing aborts retention — nothing is deleted unarchived.
   */
  archive?: (entries: AuditEntry[]) => void | Promise<void>;
  /** Clock override for tests. */
  now?: () => number;
}

export interface AuditRetentionResult {
  cutoff: string;
  archived: number;
  deleted: number;
}

export function auditRetentionCutoff(options: {
  olderThanDays?: number;
  before?: Date | string;
  now?: () => number;
}): string {
  if (options.before !== undefined && options.olderThanDays !== undefined) {
    throw new Error("Audit retention: pass olderThanDays or before, not both.");
  }
  if (options.before !== undefined) {
    const ms =
      options.before instanceof Date
        ? options.before.getTime()
        : Date.parse(options.before);
    if (!Number.isFinite(ms)) {
      throw new Error(`Audit retention: before is not a valid date/time: ${JSON.stringify(options.before)}.`);
    }
    return new Date(ms).toISOString();
  }
  const days = options.olderThanDays;
  if (days === undefined || !Number.isFinite(days) || days < 0) {
    throw new Error(
      `Audit retention: olderThanDays must be a finite number >= 0, got ${days}.`
    );
  }
  const now = options.now?.() ?? Date.now();
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
}

export async function applyAuditRetention(
  options: AuditRetentionOptions
): Promise<AuditRetentionResult> {
  if (!options.store.deleteOlderThan) {
    throw new Error(
      "Audit retention: this AuditLogStore does not implement deleteOlderThan. " +
        "Use the memory/Drizzle stores or add the method to your store."
    );
  }
  const cutoff = auditRetentionCutoff(options);
  let archived = 0;
  if (options.archive) {
    const entries = await options.store.getEntries(options.scope, {
      endDate: cutoff,
    });
    // getEntries endDate is inclusive; retention deletes strictly
    // older than the cutoff, so archive exactly that set.
    const expiring = entries.filter((e) => e.timestamp < cutoff);
    await options.archive(expiring);
    archived = expiring.length;
  }
  const deleted = await options.store.deleteOlderThan(options.scope, cutoff);
  return { cutoff, archived, deleted };
}

/** Job name for scheduled audit retention. Stable wire name. */
export const AUDIT_RETENTION_JOB_NAME = "audit.retention";

export interface AuditRetentionPayload {
  /** Tenant to retain; omit for operator-wide (system) retention. */
  tenantId?: string;
  olderThanDays?: number;
}

export interface AuditRetentionJobOptions {
  store: AuditLogStore;
  /** Default retention window when the payload omits it. */
  olderThanDays: number;
  archive?: AuditRetentionOptions["archive"];
  maxAttempts?: number;
}

/**
 * Retention as a background job — enqueue it from your cron
 * (`defineSchedule`/`runSchedules` in `@honocube/jobs`, Cloudflare
 * Cron Trigger, or VPS crontab). Idempotent: a redelivery finds
 * nothing left older than the cutoff.
 */
export function createAuditRetentionJob(
  options: AuditRetentionJobOptions
): JobDefinition<AuditRetentionPayload, typeof AUDIT_RETENTION_JOB_NAME> {
  return defineJob({
    name: AUDIT_RETENTION_JOB_NAME,
    description: "Archive and delete audit entries older than the retention window.",
    tenant: "optional",
    retry: {
      maxAttempts: options.maxAttempts ?? 3,
      initialDelayMs: 60_000,
      maxDelayMs: 3_600_000,
      backoffMultiplier: 2,
      jitter: "none",
    },
    handler: async (payload) => {
      await applyAuditRetention({
        store: options.store,
        scope: payload.tenantId
          ? tenantScope(payload.tenantId)
          : SYSTEM_TENANT_SCOPE,
        olderThanDays: payload.olderThanDays ?? options.olderThanDays,
        archive: options.archive,
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

const CSV_COLUMNS = [
  "id",
  "timestamp",
  "resource",
  "recordId",
  "action",
  "actorId",
  "impersonatorId",
  "tenantId",
  "source",
  "diff",
  "oldData",
  "newData",
  "metadata",
  "ip",
  "userAgent",
] as const;

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Audit entries as CSV (diff/old/new/metadata as JSON cells). */
export function auditEntriesToCsv(entries: readonly AuditEntry[]): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const entry of entries) {
    lines.push(
      CSV_COLUMNS.map((col) => csvCell((entry as any)[col])).join(",")
    );
  }
  return lines.join("\n") + "\n";
}

export type { AuditQueryFilter };
