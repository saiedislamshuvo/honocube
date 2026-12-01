/**
 * createCustomFieldsFeature — runtime custom fields (RFC 0003 Phase 3.3).
 *
 * Mounts `/custom-fields*` admin routes and validates create/update payloads
 * through the kernel's `Feature.validateWrite` seam.
 */

import type {
  Feature,
  FeatureContext,
  CustomFieldDefinition,
} from "@honocube/contracts";
import { validateCustomFields } from "@honocube/contracts";
import type { CustomFieldDefStore } from "./store.js";
import { createMemoryCustomFieldDefStore } from "./store.js";

export interface CustomFieldsFeatureOptions {
  /** Persistence port — memory, Drizzle, or a custom implementation. */
  store?: CustomFieldDefStore;
  /** Seed definitions at boot (registered into the store). */
  definitions?: CustomFieldDefinition[];
  /** Guards every /custom-fields route. */
  authorize?: (c: any, appContext: any) => boolean | Promise<boolean>;
}

export function createCustomFieldsFeature(
  options: CustomFieldsFeatureOptions = {}
): Feature {
  const store = options.store ?? createMemoryCustomFieldDefStore(options.definitions ?? []);

  return {
    name: "custom-fields",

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

    register(ctx: FeatureContext) {
      const api = ctx.app;

      const guard = async (c: any): Promise<Response | null> => {
        if (!options.authorize) return null;
        const appContext = c.get?.("appContext") || {};
        const ok = await options.authorize(c, appContext);
        return ok ? null : c.json({ error: "Unauthorized to manage custom fields." }, 403);
      };

      api.get("/custom-fields", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const items = await store.list(c.req.query("collection"), c.get?.("tenantId") || c.req.query("tenantId"));
        return c.json({ data: items, total: items.length });
      });

      api.post("/custom-fields", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json();
        if (!body.collection || !body.name || !body.label || !body.type) {
          return c.json({ error: "collection, name, label and type are required" }, 400);
        }
        const created = await store.create(body);
        return c.json({ data: created }, 201);
      });

      api.get("/custom-fields/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const item = await store.get(c.req.param("id"));
        if (!item) return c.json({ error: "Custom field not found" }, 404);
        return c.json({ data: item });
      });

      api.put("/custom-fields/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json();
        const updated = await store.update(c.req.param("id"), body);
        if (!updated) return c.json({ error: "Custom field not found" }, 404);
        return c.json({ data: updated });
      });

      api.delete("/custom-fields/:id", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const removed = await store.delete(c.req.param("id"));
        return c.json({ success: removed });
      });

      api.post("/custom-fields/validate", async (c: any) => {
        const denied = await guard(c);
        if (denied) return denied;
        const body = await c.req.json();
        const values = body.values || {};
        const defs = body.definitions ?? (await store.list(body.collection, body.tenantId));
        return c.json(validateCustomFields(defs, values));
      });
    },
  };
}
