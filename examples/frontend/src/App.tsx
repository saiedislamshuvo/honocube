import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AppProvider,
  ThemeProvider,
  WorkspacePage,
  WorkspaceShell,
} from "@honocube/app";
import type { ApiClientOptions } from "@honocube/core";
import { createFrontendApp } from "./honocube.js";
import { AuditPage } from "./AuditPage.js";

export interface ReferenceAppProps {
  /** API origin; defaults to same-origin (Vite proxy in dev). */
  apiBaseUrl?: string;
  /** Initial route, for tests/SSR. Defaults to the browser path. */
  initialPathname?: string;
  /** Fetch override, for tests. */
  fetch?: ApiClientOptions["fetch"];
}

/**
 * Minimal runnable reference: ThemeProvider + AppProvider (which
 * sets up the TanStack QueryClient) + WorkspaceShell +
 * WorkspacePage, with a tiny pathname router. This is wiring to
 * copy into your own app — not a turnkey product: routing, auth,
 * and branding are yours.
 */
export function ReferenceApp({
  apiBaseUrl,
  initialPathname,
  fetch: fetchOverride,
}: ReferenceAppProps): React.JSX.Element {
  const app = useMemo(
    () =>
      createFrontendApp(
        apiBaseUrl ??
          (typeof window !== "undefined"
            ? window.location.origin
            : "http://localhost:5173")
      ),
    [apiBaseUrl]
  );

  const [pathname, setPathname] = useState(
    () =>
      initialPathname ??
      (typeof window !== "undefined" ? window.location.pathname : "/")
  );

  const navigate = useCallback((href: string) => {
    if (typeof window !== "undefined") {
      window.history.pushState(null, "", href);
    }
    setPathname(href);
  }, []);

  useEffect(() => {
    const onPopState = () => setPathname(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const slug = pathname.split("/").filter(Boolean);

  return (
    <ThemeProvider>
      <AppProvider
        app={app}
        clientOptions={fetchOverride ? { fetch: fetchOverride } : undefined}
      >
        <WorkspaceShell app={app} pathname={pathname} onNavigate={navigate}>
          {pathname === "/audit" ? (
            // Opt-in plugin screen (see AuditPage.tsx): imported from
            // @honocube/audit/ui, not from @honocube/app.
            <AuditPage />
          ) : (
            <WorkspacePage
              app={app}
              params={{ slug }}
              onNavigate={navigate}
            />
          )}
        </WorkspaceShell>
      </AppProvider>
    </ThemeProvider>
  );
}
