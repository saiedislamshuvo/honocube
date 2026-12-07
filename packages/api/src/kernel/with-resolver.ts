/**
 * Resolves the Drizzle 'with' tree for a specific query target:
 * - "list" for GET /
 * - "detail" for GET /:id and mutation reloads
 * - "slug" for GET /:slugField/:value
 *
 * Supports uniform `with: { author: true }`, or scoped `with: { list: false, detail: { ... }, slug: { ... } }`.
 * `detail` is the fallback for mutation reloads and slug lookups.
 */
export function createWithResolver(config: any) {
  return (target: "list" | "detail" | "slug"): Record<string, any> | undefined => {
    if (!config.with) return undefined;

    const isScoped =
      typeof config.with === "object" &&
      ("list" in config.with || "detail" in config.with || "slug" in config.with);

    if (isScoped) {
      const scoped = config.with as any;
      if (target === "list") {
        return scoped.list === false ? undefined : scoped.list;
      }
      if (target === "slug") {
        if (scoped.slug === false) return undefined;
        if (scoped.slug !== undefined) return scoped.slug;
        return scoped.detail === false ? undefined : scoped.detail;
      }
      if (target === "detail") {
        return scoped.detail === false ? undefined : scoped.detail;
      }
    }

    return config.with as Record<string, any>;
  };
}
