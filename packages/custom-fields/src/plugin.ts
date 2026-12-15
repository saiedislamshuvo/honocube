/**
 * createCustomFieldsPlugin — runtime custom fields (RFC 0003 Phase 3.3).
 *
 * Mounts `/custom-fields*` admin routes and validates create/update payloads
 * through the kernel's `Plugin.validateWrite` seam.
 */

import type {
  Plugin,
  PluginContext,
  CustomFieldDefinition,
} from "@honocube/contracts";
import { guardPluginApp } from "@honocube/contracts";
import { validateCustomFields } from "@honocube/contracts";
import type { CustomFieldDefStore } from "./store.js";
import { createMemoryCustomFieldDefStore } from "./store.js";

export interface CustomFieldsPluginOptions {
  /** Persistence port — memory, Drizzle, or a custom implementation. */
  store?: CustomFieldDefStore;
  /** Seed definitions at boot (registered into the store). */
  definitions?: CustomFieldDefinition[];
  /** Guards every /custom-fields route. */
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
  /** Explicitly serve admin routes without authorization. Default: false (fail-closed). */
  public?: boolean;
}

/** Tenant scope comes from resolved request context only — never query/body. */
const resolvedTenantId = (c: any): string | undefined => {
  const appContext = c.get?.("appContext") || {};
  const value =
    c.get?.("tenantId") ?? appContext.tenantId ?? appContext.tenant?.id ?? appContext.user?.tenantId;
  return value != null ? String(value) : undefined;
};

export function createCustomFieldsPlugin(
  options: CustomFieldsPluginOptions = {}
): Plugin {
  const store = options.store ?? createMemoryCustomFieldDefStore(options.definitions ?? []);

  const authorization = { authorize: options.authorize, public: options.public, message: "Unauthorized to manage custom fields." };

  return {
    name: "custom-fields",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/custom-fields" }], validateWrite: true },
    permissions: ["custom-fields:manage"],
    authorization,

    async validateWrite(data, ctx) {
      // Only check keys present in the payload — partial updates must not
      // fail on untouched required fields.
      const defs = await store.list(ctx.resource);
      if (!defs.length) return { valid: true };
      const provided = Object.fromEntries(
        Object.entries(data ?? {}).filter(([, v]) => v !== undefined)
      );
      return validateCustomFields(
        defs.filter((d) => d.name in provided || (ctx.action === "create" && d.required)),
        { ...provided, ...(ctx.action === "create" ? {} : {}) }
      );
    },

    register(ctx: PluginContext) {
      const api = guardPluginApp(ctx.app, authorization, "custom-fields");


      api.get("/custom-fields", async (c: any) => {
        const items = await store.list(c.req.query("collection"), resolvedTenantId(c));
        return c.json({ data: items, total: items.length });
      });

      api.post("/custom-fields", async (c: any) => {
        const body = await c.req.json();
        if (!body.collection || !body.name || !body.label || !body.type) {
          return c.json({ error: "collection, name, label and type are required" }, 400);
        }
        const created = await store.create({ ...body, tenantId: resolvedTenantId(c) });
        return c.json({ data: created }, 201);
      });

      api.get("/custom-fields/:id", async (c: any) => {
        const item = await store.get(c.req.param("id"));
        if (!item) return c.json({ error: "Custom field not found" }, 404);
        return c.json({ data: item });
      });

      api.put("/custom-fields/:id", async (c: any) => {
        const body = await c.req.json();
        const updated = await store.update(c.req.param("id"), { ...body, tenantId: resolvedTenantId(c) });
        if (!updated) return c.json({ error: "Custom field not found" }, 404);
        return c.json({ data: updated });
      });

      api.delete("/custom-fields/:id", async (c: any) => {
        const removed = await store.delete(c.req.param("id"));
        return c.json({ success: removed });
      });

      api.post("/custom-fields/validate", async (c: any) => {
        const body = await c.req.json();
        const values = body.values || {};
        const defs = body.definitions ?? (await store.list(body.collection, resolvedTenantId(c)));
        return c.json(validateCustomFields(defs, values));
      });
    },
  };
}
