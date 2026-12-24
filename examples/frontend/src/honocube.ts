import { defineApp, defineCollection } from "@honocube/core";

/**
 * Frontend configuration for the example backend's `posts`
 * resource (examples/api-node: mounted at `/posts`, methods
 * list/detail/create/update/delete/aggregate, optimistic
 * concurrency on `version`).
 *
 * Separation first: this is the frontend's own declaration. It does
 * not import the backend resource definition, so the two can live
 * in different repos/deploys. If your monorepo shares definitions,
 * importing is optional — `defineCollection({ resource: postsResource,
 * endpoint: "/posts", fields: { …overrides } })` derives methods,
 * workflow, metadata and kernel fields from the backend definition
 * and explicit frontend config still wins (see the frontend
 * getting-started guide).
 */
export const posts = defineCollection({
  name: "posts",
  label: "Posts",
  singular: "Post",
  // Resources live in routes: the backend mounts this one at
  // `/posts`, not the `/api/<name>` default.
  endpoint: "/posts",
  // Mirror of the backend `methods` declaration, so the UI never
  // offers an operation the server did not mount.
  methods: ["list", "detail", "create", "update", "delete", "aggregate"],
  // Permission mirror: a present config default-hides every method
  // it does not explicitly grant. Denied presentation is
  // configurable (`permissionPresentation: "disable" | "show"`,
  // per method or app-wide); hide is the default. Presentation
  // only — the server still authorizes every request.
  permissions: {
    list: true,
    detail: true,
    create: true,
    update: true,
    delete: true,
    aggregate: true,
  },
  // Aggregate is mounted and granted, so the table shows a generic
  // metric summary (no charts in core; those are a plugin concern).
  aggregate: { metrics: ["count"] },
  // Kernel-managed: stripped from write payloads, read-only in forms.
  systemFields: ["id", "version"],
  versionControl: { field: "version" },
  fields: {
    id: { type: "number", label: "ID", readOnly: true },
    title: { type: "text", label: "Title", required: true },
    content: { type: "textarea", label: "Content" },
    version: { type: "number", label: "Version", readOnly: true },
  },
  table: { columns: ["id", "title", "content"] },
});

export function createFrontendApp(apiBaseUrl: string) {
  return defineApp({
    title: "Honocube Reference",
    // Same-origin by default: the Vite proxy forwards `/posts` to
    // the example API (see vite.config.ts). Point this at your API
    // origin when the frontend is served separately.
    apiBaseUrl,
    collections: [posts],
  });
}
