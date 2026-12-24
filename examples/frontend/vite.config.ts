import { defineConfig } from "vite";

/**
 * Reference wiring, not a turnkey app.
 *
 * The example backend (examples/api-node) mounts its `posts`
 * resource at `/posts` behind a starter-grade shared API key. The
 * key must never ship in a browser bundle, so the Vite dev/preview
 * proxy injects `x-api-key` server-side from the API_KEY
 * environment variable (the same value the API example runs with).
 * A real deployment replaces the shared key with per-user session /
 * JWT auth on the API and drops this proxy header.
 */
const apiOrigin = process.env.HONOCUBE_API_ORIGIN ?? "http://localhost:3000";
const apiKey = process.env.API_KEY;

const proxy = {
  "/posts": {
    target: apiOrigin,
    changeOrigin: true,
    configure: (proxyServer: {
      on: (
        event: "proxyReq",
        listener: (proxyReq: { setHeader: (name: string, value: string) => void }) => void
      ) => void;
    }) => {
      proxyServer.on("proxyReq", (proxyReq) => {
        if (apiKey) proxyReq.setHeader("x-api-key", apiKey);
      });
    },
  },
  "/health": { target: apiOrigin, changeOrigin: true },
};

export default defineConfig({
  // No @vitejs/plugin-react: Vite's built-in JSX transform is
  // enough for this reference (add the plugin in your app for
  // Fast Refresh).
  server: { port: 5173, proxy },
  preview: { port: 4173, proxy },
});
