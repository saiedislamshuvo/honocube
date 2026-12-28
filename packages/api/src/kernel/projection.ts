import type { Context } from "hono";
import type { ResolvedTenancyContext } from "../policy/tenancy.js";
import { isRecursable } from "./guards.js";
import { isRecordIndependentFieldRule } from "../policy/access/field.js";

/**
 * Builds the response projector for a resource. `finalize` shapes a record
 * for output: hidden fields, field-level read policy (FLAC), computed/
 * virtual fields, media URL resolution, relation recursion with tenant
 * visibility, and consumer transforms.
 *
 * Order is a security invariant (P0.3): hidden/FLAC removal runs BEFORE
 * computed fields, so a computed resolver sees only the caller-visible
 * row and cannot launder a hidden or FLAC-denied value back into the
 * response. Related-row tenant visibility is decided from the RAW related
 * row before recursive projection, so hiding the tenant field (or the row
 * lacking one) cannot defeat the check (H3).
 *
 * Batch hoist: one `finalize` call over an array (or one row with
 * relations) shares a batch context — hidden sets, computed config,
 * relation lists, the readable-tenant set, and record-independent FLAC
 * decisions (boolean / role-array / role-string-without-`auth.can`) are
 * computed once per config per batch, not once per row. Function rules
 * and string rules under `auth.can` may depend on the record, so they
 * still evaluate per row, sequentially, against the same pre-decision
 * snapshot. When the caller already computed `deniedReadFields` for the
 * root config (list does), record-independent decisions reuse it.
 */
export function createProjector(
  globalConfig: any,
  config: any,
  evaluateFieldRule: (
    rule: boolean | string | string[] | ((appContext: any, record?: any) => boolean | Promise<boolean>),
    appContext: any,
    record?: any
  ) => Promise<boolean>
) {
  interface ConfigHoist {
    hidden: Set<string>;
    fieldEntries: Array<[string, any]>;
    flacCache: Map<string, Promise<boolean>>;
    computedByMethod: Map<string, { entries: Array<[string, any]>; names: Set<string> }>;
    relations: any[];
  }
  interface Batch {
    appContext: any;
    c?: Context;
    method: "list" | "detail";
    tenancy?: ResolvedTenancyContext;
    deniedFields?: Set<string>;
    hoists: Map<any, ConfigHoist>;
    allowedTenants: Set<string>;
  }

  const hoistFor = (batch: Batch, localConfig: any): ConfigHoist => {
    let hoist = batch.hoists.get(localConfig);
    if (!hoist) {
      hoist = {
        hidden: new Set([...(localConfig.hidden as string[] ?? []), ...(localConfig.writeOnly as string[] ?? [])]),
        fieldEntries: localConfig.fields
          ? Object.entries(localConfig.fields as Record<string, any>)
          : [],
        flacCache: new Map(),
        computedByMethod: new Map(),
        relations: localConfig.relations
          ? [
              ...(localConfig.relations.one ?? []),
              ...(localConfig.relations.many ?? []),
              ...(localConfig.relations.pivots ?? []),
            ]
          : [],
      };
      batch.hoists.set(localConfig, hoist);
    }
    return hoist;
  };

  const computedFor = (hoist: ConfigHoist, localConfig: any, method: string) => {
    let computed = hoist.computedByMethod.get(method);
    if (!computed) {
      const computedConfig = {
        ...(typeof localConfig.virtualFields === "object" && localConfig.virtualFields !== null ? localConfig.virtualFields : {}),
        ...(typeof localConfig.computed === "object" && localConfig.computed !== null ? localConfig.computed : {}),
      };
      const entries: Array<[string, any]> = [];
      const names = new Set<string>();
      for (const [fieldName, def] of Object.entries(computedConfig as Record<string, any>)) {
        if (!def) continue;
        if (typeof def === "object" && def.methods && Array.isArray(def.methods) && !def.methods.includes(method)) {
          continue;
        }
        entries.push([fieldName, def]);
        names.add(fieldName);
      }
      computed = { entries, names };
      hoist.computedByMethod.set(method, computed);
    }
    return computed;
  };

  const project = async (batch: Batch, row: any, localConfig: any): Promise<any> => {
    if (!row) return row;
    if (Array.isArray(row)) {
      return await Promise.all(row.map((r) => project(batch, r, localConfig)));
    }

    const currentConfig = localConfig === config ? config : localConfig;
    const hoist = hoistFor(batch, currentConfig);
    const { hidden } = hoist;
    let out = { ...row };

    // 2. Hide local fields
    for (const key of hidden) {
      delete out[key];
    }

    // 2.5 Field-Level Access Control (FLAC) on read. Decisions are
    // evaluated against the hidden-stripped row and applied together, so
    // one field's removal cannot change another field's rule outcome.
    const applyFlac = async (target: Record<string, any>, onlyFields?: Set<string>) => {
      if (!currentConfig.fields) return;
      const decisions: Array<{ fieldName: string; rule: any; allowed: boolean }> = [];
      for (const [fieldName, rule] of hoist.fieldEntries) {
        if (onlyFields && !onlyFields.has(fieldName)) continue;
        if (rule.read === undefined || !(fieldName in target)) continue;
        let allowed: boolean;
        if (isRecordIndependentFieldRule(rule.read, globalConfig)) {
          if (currentConfig === config && batch.deniedFields) {
            allowed = !batch.deniedFields.has(fieldName);
          } else {
            let decision = hoist.flacCache.get(fieldName);
            if (!decision) {
              decision = evaluateFieldRule(rule.read, batch.appContext);
              hoist.flacCache.set(fieldName, decision);
            }
            allowed = await decision;
          }
        } else {
          // Record-dependent: per row, sequential, same snapshot.
          allowed = await evaluateFieldRule(rule.read, batch.appContext, target);
        }
        decisions.push({ fieldName, rule, allowed });
      }
      for (const { fieldName, rule, allowed } of decisions) {
        if (!allowed) {
          if (rule.mask !== undefined) {
            target[fieldName] = typeof rule.mask === "function" ? rule.mask(target[fieldName]) : rule.mask;
          } else {
            delete target[fieldName];
          }
        }
      }
    };
    await applyFlac(out);

    // 3. Evaluate Computed / Virtual Fields — after hidden/FLAC removal,
    // so resolvers receive the caller-visible row only.
    const computed = computedFor(hoist, currentConfig, batch.method);
    if (computed.entries.length > 0) {
      for (const [fieldName, def] of computed.entries) {
        try {
          if (typeof def === "function") {
            out[fieldName] = await def(out, batch.c, batch.appContext);
          } else if (typeof def.resolve === "function") {
            try {
              out[fieldName] = await def.resolve(out, batch.c, batch.appContext);
            } catch (err) {
              if ("fallback" in def) {
                out[fieldName] = def.fallback;
              } else {
                if (globalConfig?.logger?.error) {
                  globalConfig.logger.error(`Error computing virtual field '${fieldName}':`, err);
                } else {
                  console.error(`[HonoCube ERROR] Error computing virtual field '${fieldName}':`, err);
                }
                out[fieldName] = null;
              }
            }
          }
        } catch (err) {
          if (typeof def === "object" && "fallback" in def) {
            out[fieldName] = def.fallback;
          } else {
            if (globalConfig?.logger?.error) {
              globalConfig.logger.error(`Error computing virtual field '${fieldName}':`, err);
            } else {
              console.error(`[HonoCube ERROR] Error computing virtual field '${fieldName}':`, err);
            }
            out[fieldName] = null;
          }
        }
      }
      // A computed field that is itself hidden or FLAC-denied for this
      // caller is stripped/masked like any stored field.
      for (const fieldName of computed.names) {
        if (hidden.has(fieldName)) delete out[fieldName];
      }
      await applyFlac(out, computed.names);
    }

    // 4. Resolve Media URLs
    if (globalConfig?.mediaBaseUrl && currentConfig.uploads) {
       for (const fieldName in currentConfig.uploads) {
         if (out[fieldName] && typeof out[fieldName] === 'string' && !out[fieldName].startsWith('http')) {
           out[fieldName] = `${globalConfig.mediaBaseUrl}${out[fieldName]}`;
         }
       }
    }

    // 5. Recursive check for relations
    if (localConfig.relations) {
      for (const rel of hoist.relations) {
        // Ensure we only recurse if the property is actually a relation object/array,
        // and NOT just a simple string URL from an upload field.
        if (out[rel.name] !== undefined && isRecursable(out[rel.name])) {
          // Capture the RAW related rows before projection: the tenant
          // check must not depend on fields projection may strip (H3).
          const rawRelated = out[rel.name];
          const related = await project(batch, rawRelated, rel);
          // Related rows the caller's readable tenants do not hold are
          // not exposed. A tenanted relation whose raw row lacks a tenant
          // value fails closed; only a relation explicitly declared
          // global (`tenancy: false`) skips the check.
          const { tenancy, allowedTenants: allowed } = batch;
          if (
            tenancy?.isTenancyActive && !tenancy.isBypassed &&
            rel.tenancy !== false && allowed.size > 0
          ) {
            const tenantField = tenancy.tenantField;
            const visible = (raw: any) =>
              raw !== null && typeof raw === "object" &&
              tenantField in raw &&
              raw[tenantField] !== null && raw[tenantField] !== undefined && raw[tenantField] !== "" &&
              allowed.has(String(raw[tenantField]));
            out[rel.name] = Array.isArray(related)
              ? related.filter((_r: any, i: number) => visible(rawRelated[i]))
              : visible(rawRelated) ? related : null;
          } else {
            out[rel.name] = related;
          }
        }
      }
    }

    // 6. Apply Transformation
    if (localConfig.transform) {
      out = await localConfig.transform(out, batch.appContext);
    }

    // 7. JSON safety: bigint columns (pg/mysql mode "bigint") read
    // back as JS bigint, which JSON.stringify refuses \u2014 every
    // response carrying one 500'd. Emit the exact string form
    // (Number() would round beyond 2^53), recursively for relations
    // and computed/transform output.
    const jsonSafe = (value: any): any => {
      if (typeof value === "bigint") return value.toString();
      if (Array.isArray(value)) return value.map(jsonSafe);
      if (value && typeof value === "object" && !(value instanceof Date)) {
        let changed = false;
        const copy: Record<string, any> = {};
        for (const [k, v] of Object.entries(value)) {
          copy[k] = jsonSafe(v);
          if (copy[k] !== v) changed = true;
        }
        return changed ? copy : value;
      }
      return value;
    };
    return jsonSafe(out);
  };

  const finalize = async (
    row: any,
    appContext: any,
    localConfig: any = config,
    c?: Context,
    method: "list" | "detail" = "detail",
    tenancy?: ResolvedTenancyContext,
    options?: { deniedFields?: Set<string> }
  ): Promise<any> => {
    if (!row) return row;
    const readable = tenancy?.readableTenants ?? tenancy?.tenantVal;
    const batch: Batch = {
      appContext,
      c,
      method,
      tenancy,
      deniedFields: options?.deniedFields,
      hoists: new Map(),
      allowedTenants: new Set(
        (Array.isArray(readable) ? readable : readable != null && readable !== "" ? [readable] : []).map(String)
      ),
    };
    return project(batch, row, localConfig);
  };

  return { finalize };
}
