/**
 * Tenant settings / singleton — one key-value bucket per company.
 *
 * Lives in `@honocube/metadata` because settings are the same kind
 * of thing metadata already owns: dynamic, tenant-scoped values the
 * developer did not model as resource columns. The contract
 * (`SettingsService`/`SettingsStore`) lives in `@honocube/contracts`
 * so other packages (currency's company base currency) depend on
 * the interface only, never on this package.
 *
 * Tenancy: scope exists only when tenancy is enabled. Single mode
 * (`tenancy: { mode: "single" }`) is one bucket and callers pass no
 * tenant at all. Multi mode fails closed: an operation without a
 * resolved tenant throws, and there is no shared/global overlay —
 * company settings are the company's own.
 *
 * Persistence is explicit (table-ports pattern): pass the Drizzle
 * store from `@honocube/metadata/drizzle` over your own `settings`
 * table (gist in the feature-tables guide), your own port, or the
 * memory store as an explicit dev/test choice. No implicit default.
 */

import type {
  Plugin,
  PluginAuthorizeContext,
  PluginContext,
  PluginTenancyOptions,
  RuntimeKind,
  RuntimeStateConfig,
  SettingRecord,
  SettingValue,
  SettingsScopeArg,
  SettingsService,
  SettingsStore,
  PluginTenantScope,
} from "@honocube/contracts";
import {
  assertSettingValue,
  assertStoreChoice,
  assertValidSettingKey,
  guardPluginApp,
  normalizeTenantScope,
  requireTenant,
  singleTenantScope,
  tagMemoryStore,
} from "@honocube/contracts";

export interface SettingsServiceOptions {
  /** Required explicit store — no implicit in-memory default. */
  store: SettingsStore;
  /** Default multi; `{ mode: "single" }` = one bucket, no tenant. */
  tenancy?: PluginTenancyOptions;
  /**
   * Developer-declared defaults, returned when a key was never set
   * (and again after delete). This is the typed half of settings:
   * declare the keys your app understands here, with validators.
   */
  defaults?: Record<string, SettingValue>;
  /**
   * Per-key validators run on every `set`. Throw (or return false)
   * to reject. Keys without a validator accept any JSON-safe value.
   */
  validators?: Record<
    string,
    (value: SettingValue) => boolean | void | Promise<boolean | void>
  >;
}

export function createSettingsService(
  options: SettingsServiceOptions
): SettingsService {
  if (!options?.store) {
    throw new Error(
      "createSettingsService: store is required — there is no implicit " +
        "in-memory default. Pass createDrizzleSettingsStore({ db, table }) " +
        'from "@honocube/metadata/drizzle", your own SettingsStore port, ' +
        "or createMemorySettingsStore() as an explicit dev/test choice."
    );
  }
  const single = options.tenancy?.mode === "single";
  const defaults = options.defaults ?? {};
  for (const [key, value] of Object.entries(defaults)) {
    assertValidSettingKey(key);
    assertSettingValue(value, key);
  }

  const resolveScope = (scope?: SettingsScopeArg): PluginTenantScope => {
    if (single) {
      // Tenancy is not enabled: settings are just settings. A tenant
      // argument here is a wiring bug — fail loud, never bucket by it.
      const normalized = normalizeTenantScope(scope);
      if (normalized && normalized.mode === "multi") {
        throw new Error(
          "Settings are in single mode (tenancy not enabled) but a tenant " +
            "scope was passed. Remove the scope, or enable tenancy."
        );
      }
      return singleTenantScope(options.tenancy);
    }
    const normalized = normalizeTenantScope(scope);
    if (!normalized || normalized.mode === "single") {
      throw new Error(
        "Settings require a resolved tenant scope when tenancy is enabled " +
          "— there is no global/all-tenants settings bucket. Pass the " +
          "scope from requireTenant (routes) or tenantScope(id) " +
          "(trusted code), or use tenancy: { mode: \"single\" }."
      );
    }
    if (normalized.mode === "system") {
      throw new Error(
        "Settings have no system/global bucket: company settings belong " +
          "to one tenant. Pass that tenant's scope."
      );
    }
    return normalized;
  };

  return {
    async get(key, scope) {
      assertValidSettingKey(key);
      const record = await options.store.get(resolveScope(scope), key);
      if (record) return record.value;
      return key in defaults ? defaults[key] : undefined;
    },
    async set(key, value, scope) {
      assertValidSettingKey(key);
      assertSettingValue(value, key);
      const validator = options.validators?.[key];
      if (validator && (await validator(value)) === false) {
        throw new Error(`Setting "${key}" rejected value ${JSON.stringify(value)}.`);
      }
      const resolved = resolveScope(scope);
      return options.store.set(resolved, {
        tenantId: single ? undefined : resolved.tenantId,
        key,
        value,
        updatedAt: new Date().toISOString(),
      });
    },
    async delete(key, scope) {
      assertValidSettingKey(key);
      return options.store.delete(resolveScope(scope), key);
    },
    async list(scope) {
      const records = await options.store.list(resolveScope(scope));
      const effective: Record<string, SettingValue> = { ...defaults };
      for (const record of records) effective[record.key] = record.value;
      return effective;
    },
  };
}

/**
 * In-memory settings store — explicit dev/test choice only (tagged,
 * so multi-process runtimes warn like every other memory store).
 */
export function createMemorySettingsStore(): SettingsStore {
  const rows = new Map<string, SettingRecord>();
  const bucket = (scope: PluginTenantScope) =>
    scope.mode === "single" ? "" : scope.tenantId;
  const id = (scope: PluginTenantScope, key: string) =>
    `${bucket(scope)}\0${key}`;
  return tagMemoryStore(
    {
      get(scope, key) {
        // The bucket is part of the key: another tenant's row is
        // simply absent here, never visible.
        const row = rows.get(id(scope, key));
        return row ? { ...row } : undefined;
      },
      list(scope) {
        return [...rows.values()]
          .filter((row) => bucket(scope) === (row.tenantId ?? ""))
          .map((row) => ({ ...row }));
      },
      set(scope, record) {
        const stored: SettingRecord = {
          ...record,
          tenantId: scope.mode === "single" ? undefined : scope.tenantId,
        };
        rows.set(id(scope, record.key), stored);
        return { ...stored };
      },
      delete(scope, key) {
        return rows.delete(id(scope, key));
      },
    },
    "metadata.settings"
  );
}

export interface SettingsPluginOptions extends SettingsServiceOptions {
  /**
   * Guards every /settings route (read + write actions). Default
   * deny: absent this hook (and without `public: true`) routes 403.
   * Company settings are admin data — gate writes with a tenant
   * admin check.
   */
  authorize?: (
    c: any,
    appContext: any,
    context: PluginAuthorizeContext
  ) => boolean | Promise<boolean>;
  /** Explicitly serve routes without authorization. Default false. */
  public?: boolean;
  runtime?: RuntimeKind;
  state?: RuntimeStateConfig;
}

/**
 * Mounts `/settings` + `/settings/:key` over a settings service.
 * Separate from the metadata plugin on purpose: an app can take
 * settings without metadata definitions, and vice versa. The same
 * service instance is what currency (or any package) reads through
 * the contracts interface.
 */
export function createSettingsPlugin(options: SettingsPluginOptions): Plugin {
  const service = createSettingsService(options);
  const authorization = {
    authorize: options.authorize,
    public: options.public,
    message: "Unauthorized to manage settings.",
  };
  const assertStore = (runtime?: RuntimeKind, state?: RuntimeStateConfig) =>
    assertStoreChoice({
      concern: "metadata.settings",
      store: options.store,
      runtime,
      state,
    });
  if (options.runtime !== undefined || options.state !== undefined) {
    assertStore(options.runtime, options.state);
  }

  return {
    name: "settings",
    apiVersion: 1,
    capabilities: { routes: [{ prefix: "/settings" }] },
    permissions: ["settings:manage"],
    authorization,

    register(ctx: PluginContext) {
      assertStore(ctx.runtime ?? options.runtime, ctx.state ?? options.state);
      const api = guardPluginApp(ctx.app, authorization, "settings");

      api.get("/settings", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const data = await service.list(tenant.scope);
        return c.json({ data, total: Object.keys(data).length });
      });

      api.get("/settings/:key", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const key = c.req.param("key");
        try {
          assertValidSettingKey(key);
        } catch (err: any) {
          return c.json({ error: err.message }, 400);
        }
        const value = await service.get(key, tenant.scope);
        if (value === undefined) {
          return c.json({ error: `Setting "${key}" is not set.` }, 404);
        }
        return c.json({ data: { key, value } });
      });

      api.put("/settings/:key", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        const body = await c.req.json().catch(() => ({}));
        if (!("value" in body)) {
          return c.json({ error: "value is required." }, 400);
        }
        try {
          const record = await service.set(
            c.req.param("key"),
            body.value,
            tenant.scope
          );
          return c.json({ data: record });
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to set setting." }, 400);
        }
      });

      api.delete("/settings/:key", async (c: any) => {
        const tenant = requireTenant(c, options.tenancy);
        if (!tenant.ok) return tenant.response;
        try {
          const deleted = await service.delete(
            c.req.param("key"),
            tenant.scope
          );
          return c.json({ success: deleted });
        } catch (err: any) {
          return c.json({ error: err?.message || "Failed to delete setting." }, 400);
        }
      });
    },
  };
}
