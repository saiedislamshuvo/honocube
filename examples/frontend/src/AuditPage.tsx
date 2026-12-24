import React, { useEffect, useState } from "react";
import { useApiClient, type AuditEntry } from "@honocube/core";
// Plugin screens are opt-in imports from the owning plugin package.
// @honocube/app itself depends on no plugin.
import { AuditTrailView, createAuditClient } from "@honocube/audit/ui";

/**
 * Opt-in plugin screen example: the audit plugin's UI, wired to its
 * real routes (GET /audit-logs) through the shared ApiClient. Only
 * rendered when the host mounts the audit plugin and routes here.
 */
export function AuditPage(): React.JSX.Element {
  const client = useApiClient();
  const [entries, setEntries] = useState<AuditEntry[] | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    createAuditClient(client)
      .listEntries({ limit: 50 })
      .then((rows) => {
        if (!cancelled) setEntries(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Audit log unavailable");
          setEntries([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client]);

  return (
    <section>
      <h1>Audit log</h1>
      {error ? <p role="alert">{error}</p> : null}
      <AuditTrailView entries={entries} isLoading={entries === undefined} />
    </section>
  );
}
