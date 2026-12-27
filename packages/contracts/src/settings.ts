/**
 * Tenant settings / singleton contract.
 *
 * Settings are the small key-value facts that belong to one company
 * (tenant) rather than to a record: base currency, timezone, fiscal
 * year start. They are a builder primitive, not a product feature —
 * a small single-currency app never installs or reads them.
 *
 * Tenancy rule (same as metadata): tenant scope exists only when
 * tenancy is enabled. In single mode settings are just settings —
 * callers pass no tenant and every key lives in one bucket. In multi
 * mode every operation takes an explicit {@link PluginTenantScope}
 * and one tenant can never read or write another tenant's settings;
 * there is no shared/global overlay and no all-tenants fallback.
 *
 * The developer owns the table (gist + adapter pattern, see
 * `@honocube/metadata`): Honocube never creates it. Values are
 * JSON-safe; typed access is the developer's schema/defaults passed
 * to the settings service, not a free-form bag Honocube guesses at.
 */

import type { PluginTenantScope } from "./plugin-tenant.js";

/** JSON-safe setting value. `null` is a stored value, not "unset". */
export type SettingValue =
  | string
  | number
  | boolean
  | null
  | SettingValue[]
  | { [key: string]: SettingValue };

/** One stored setting row. `tenantId` absent = single-mode bucket. */
export interface SettingRecord {
  tenantId?: string;
  key: string;
  value: SettingValue;
  /** ISO timestamp of the last write. */
  updatedAt: string;
}

/**
 * Persistence port for settings. Implementations take an explicit
 * scope on every operation; the single-mode scope is the only bucket
 * a non-tenant deployment ever uses.
 */
export interface SettingsStore {
  get(
    scope: PluginTenantScope,
    key: string
  ): SettingRecord | undefined | Promise<SettingRecord | undefined>;
  list(
    scope: PluginTenantScope
  ): SettingRecord[] | Promise<SettingRecord[]>;
  /** Insert-or-replace one key inside the scope. Never cross-tenant. */
  set(
    scope: PluginTenantScope,
    record: SettingRecord
  ): SettingRecord | Promise<SettingRecord>;
  delete(scope: PluginTenantScope, key: string): boolean | Promise<boolean>;
}

/**
 * What callers pass to name a settings bucket: a resolved tenant
 * scope (multi mode), a bare tenant id (trusted server code), or
 * nothing at all in single mode. Routes must pass the scope from
 * `requireTenant`, never a tenant named in a body/query.
 */
export type SettingsScopeArg =
  | PluginTenantScope
  | string
  | number
  | undefined;

/**
 * The settings service surface other packages depend on (currency
 * reads `baseCurrency` through this interface only — it never
 * imports the metadata package that implements it).
 */
export interface SettingsService {
  /** Stored value, else the configured default, else `undefined`. */
  get(
    key: string,
    scope?: SettingsScopeArg
  ): Promise<SettingValue | undefined>;
  /** Validates (when a validator is registered) and stores one key. */
  set(
    key: string,
    value: SettingValue,
    scope?: SettingsScopeArg
  ): Promise<SettingRecord>;
  /** Removes a stored value; the default (if any) applies again. */
  delete(key: string, scope?: SettingsScopeArg): Promise<boolean>;
  /** Effective settings: defaults overlaid with stored values. */
  list(scope?: SettingsScopeArg): Promise<Record<string, SettingValue>>;
}

/** Setting keys are dotted identifiers: `baseCurrency`, `company.timezone`. */
export const SETTING_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/;

export function assertValidSettingKey(key: unknown): asserts key is string {
  if (typeof key !== "string" || !SETTING_KEY_PATTERN.test(key)) {
    throw new Error(
      `Setting key must match ${SETTING_KEY_PATTERN} ` +
        `(e.g. "baseCurrency", "company.timezone"), got ${JSON.stringify(key)}.`
    );
  }
}

/** Deep JSON-safety check — settings values must round-trip through JSON. */
export function assertSettingValue(
  value: unknown,
  key = "value"
): asserts value is SettingValue {
  const check = (v: unknown, path: string): void => {
    if (v === null || typeof v === "string" || typeof v === "boolean") return;
    if (typeof v === "number") {
      if (!Number.isFinite(v)) {
        throw new Error(`Setting "${key}" at ${path} must be a finite number.`);
      }
      return;
    }
    if (Array.isArray(v)) {
      v.forEach((item, i) => check(item, `${path}[${i}]`));
      return;
    }
    if (typeof v === "object") {
      for (const [k, item] of Object.entries(v as Record<string, unknown>)) {
        if (item === undefined) {
          throw new Error(
            `Setting "${key}" at ${path}.${k} is undefined; settings values must be JSON-safe (use null).`
          );
        }
        check(item, `${path}.${k}`);
      }
      return;
    }
    throw new Error(
      `Setting "${key}" at ${path} must be JSON-safe (string, number, boolean, null, array or object); got ${typeof v}.`
    );
  };
  check(value, key);
}

/**
 * The well-known company base-currency setting key. Currency reads
 * this key from tenant settings; small apps that never set it keep
 * the manager's configured/default base currency.
 */
export const BASE_CURRENCY_SETTING_KEY = "baseCurrency";
