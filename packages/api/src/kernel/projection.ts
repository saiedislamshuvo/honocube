import type { Context } from "hono";
import type { ResolvedTenancyContext } from "../tenancy/index.js";
import { isRecursable } from "./guards.js";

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
  const finalize = async (
    row: any,
    appContext: any,
    localConfig: any = config,
    c?: Context,
    method: "list" | "detail" = "detail",
    tenancy?: ResolvedTenancyContext
  ): Promise<any> => {
    if (!row) return row;

    // 1. Handle Array
    if (Array.isArray(row)) {
      return await Promise.all(row.map(r => finalize(r, appContext, localConfig, c, method, tenancy)));
    }

    const currentConfig = localConfig === config ? config : localConfig;
    const hidden = new Set(currentConfig.hidden as string[] ?? []);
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
      for (const [fieldName, rule] of Object.entries(currentConfig.fields as Record<string, any>)) {
        if (onlyFields && !onlyFields.has(fieldName)) continue;
        if (rule.read !== undefined && fieldName in target) {
          decisions.push({
            fieldName,
            rule,
            allowed: await evaluateFieldRule(rule.read, appContext, target),
          });
        }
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
    const computedConfig = {
      ...(typeof currentConfig.virtualFields === "object" && currentConfig.virtualFields !== null ? currentConfig.virtualFields : {}),
      ...(typeof currentConfig.computed === "object" && currentConfig.computed !== null ? currentConfig.computed : {}),
    };
    const computedNames = new Set<string>();

    if (Object.keys(computedConfig).length > 0) {
      for (const [fieldName, def] of Object.entries(computedConfig as Record<string, any>)) {
        if (!def) continue;
        if (typeof def === "object" && def.methods && Array.isArray(def.methods) && !def.methods.includes(method)) {
          continue;
        }
        computedNames.add(fieldName);
        try {
          if (typeof def === "function") {
            out[fieldName] = await def(out, c, appContext);
          } else if (typeof def.resolve === "function") {
            try {
              out[fieldName] = await def.resolve(out, c, appContext);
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
      for (const fieldName of computedNames) {
        if (hidden.has(fieldName)) delete out[fieldName];
      }
      await applyFlac(out, computedNames);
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
      const allRels = [
        ...(localConfig.relations.one ?? []),
        ...(localConfig.relations.many ?? []),
        ...(localConfig.relations.pivots ?? [])
      ];

      for (const rel of allRels) {
        // Ensure we only recurse if the property is actually a relation object/array,
        // and NOT just a simple string URL from an upload field.
        if (out[rel.name] !== undefined && isRecursable(out[rel.name])) {
          // Capture the RAW related rows before projection: the tenant
          // check must not depend on fields projection may strip (H3).
          const rawRelated = out[rel.name];
          const related = await finalize(rawRelated, appContext, rel, c, method, tenancy);
          // Related rows the caller's readable tenants do not hold are
          // not exposed. A tenanted relation whose raw row lacks a tenant
          // value fails closed; only a relation explicitly declared
          // global (`tenancy: false`) skips the check.
          const readable = tenancy?.readableTenants ?? tenancy?.tenantVal;
          const allowed = new Set(
            (Array.isArray(readable) ? readable : readable != null && readable !== "" ? [readable] : []).map(String)
          );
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
      out = await localConfig.transform(out, appContext);
    }

    return out;
  };

  return { finalize };
}
