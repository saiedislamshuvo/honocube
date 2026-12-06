import type { Context } from "hono";
import type { ResolvedTenancyContext } from "../tenancy/index.js";
import { isRecursable } from "./guards.js";

/**
 * Builds the response projector for a resource. `finalize` shapes a record
 * for output: computed/virtual fields, hidden fields, field-level read
 * policy (FLAC), media URL resolution, relation recursion with tenant
 * visibility, and consumer transforms.
 *
 * Related rows the caller's tenant does not hold are never exposed.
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

    // 1.5 Evaluate Computed / Virtual Fields
    const computedConfig = {
      ...(typeof currentConfig.virtualFields === "object" && currentConfig.virtualFields !== null ? currentConfig.virtualFields : {}),
      ...(typeof currentConfig.computed === "object" && currentConfig.computed !== null ? currentConfig.computed : {}),
    };

    if (Object.keys(computedConfig).length > 0) {
      for (const [fieldName, def] of Object.entries(computedConfig as Record<string, any>)) {
        if (!def) continue;
        if (typeof def === "object" && def.methods && Array.isArray(def.methods) && !def.methods.includes(method)) {
          continue;
        }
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
    }

    // 2. Hide local fields
    for (const key of hidden) {
      delete out[key];
    }

    // 2.5 Field-Level Access Control (FLAC) on read
    if (currentConfig.fields) {
      for (const [fieldName, rule] of Object.entries(currentConfig.fields as Record<string, any>)) {
        if (rule.read !== undefined && fieldName in out) {
          const isAllowed = await evaluateFieldRule(rule.read, appContext, out);
          if (!isAllowed) {
            if (rule.mask !== undefined) {
              out[fieldName] = typeof rule.mask === "function" ? rule.mask(out[fieldName]) : rule.mask;
            } else {
              delete out[fieldName];
            }
          }
        }
      }
    }

    // 3. Resolve Media URLs
    if (globalConfig?.mediaBaseUrl && currentConfig.uploads) {
       for (const fieldName in currentConfig.uploads) {
         if (out[fieldName] && typeof out[fieldName] === 'string' && !out[fieldName].startsWith('http')) {
           out[fieldName] = `${globalConfig.mediaBaseUrl}${out[fieldName]}`;
         }
       }
    }

    // 4. Recursive check for relations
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
          const related = await finalize(out[rel.name], appContext, rel, c, method, tenancy);
          // Related rows the caller's tenant does not hold are not exposed.
          if (tenancy?.isTenancyActive && !tenancy.isBypassed && tenancy.tenantVal != null && tenancy.tenantVal !== "") {
            const allowed = new Set(
              (Array.isArray(tenancy.tenantVal) ? tenancy.tenantVal : [tenancy.tenantVal]).map(String)
            );
            const tenantField = tenancy.tenantField;
            const visible = (r: any) =>
              !r || typeof r !== "object" || !(tenantField in r) || allowed.has(String(r[tenantField]));
            out[rel.name] = Array.isArray(related)
              ? related.filter(visible)
              : visible(related) ? related : null;
          } else {
            out[rel.name] = related;
          }
        }
      }
    }

    // 5. Apply Transformation
    if (localConfig.transform) {
      out = await localConfig.transform(out, appContext);
    }

    return out;
  };

  return { finalize };
}
