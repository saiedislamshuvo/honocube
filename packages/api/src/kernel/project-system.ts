/**
 * System projection (P0.3 / H2): shapes a record for audiences that are not
 * a known caller — outbox payloads (and the webhooks delivered from them),
 * audit diffs and snapshots.
 *
 * Rules, mirroring Frappe permlevel discipline:
 * - `hidden` fields are always stripped. There is no opt-in.
 * - FLAC-restricted fields (a `fields[x].read` rule that is not literally
 *   `true`) are stripped, or masked when the rule declares `mask`. The
 *   system audience has no roles, so any role/permission/predicate rule
 *   restricts the field here even if the writer could read it.
 * - `includeRestrictedFields` on the resource is the explicit opt-in:
 *   `true` includes every FLAC-restricted field, a string array includes
 *   only the named ones. Hidden fields stay stripped either way.
 *
 * Audit `excludeFields`/`maskFields` config is additive on top of this —
 * it can remove or mask more, never resurrect what this projector removed.
 */

/** Whether `fieldName` is opted back into system payloads. */
function isOptedIn(config: any, fieldName: string): boolean {
  const optIn = config?.includeRestrictedFields;
  if (optIn === true) return true;
  return Array.isArray(optIn) && optIn.includes(fieldName);
}

/**
 * Fields restricted for the system audience: every field whose read rule
 * is present and not literally `true`, minus the opt-ins. A rule of
 * `read: true` is unrestricted; `read: false`, role arrays, permission
 * strings and predicates all restrict.
 */
export function systemRestrictedFields(config: any): Map<string, any> {
  const restricted = new Map<string, any>();
  for (const [fieldName, rule] of Object.entries((config?.fields ?? {}) as Record<string, any>)) {
    if (rule?.read !== undefined && rule.read !== true && !isOptedIn(config, fieldName)) {
      restricted.set(fieldName, rule);
    }
  }
  return restricted;
}

/** Hidden field names for a resource (or relation) config. */
export function systemHiddenFields(config: any): Set<string> {
  // writeOnly is equally never-readable for the system audience.
  return new Set<string>([
    ...((config?.hidden as string[] | undefined) ?? []),
    ...((config?.writeOnly as string[] | undefined) ?? []),
  ]);
}

/**
 * Projects one record for the system audience. Returns a shallow copy;
 * nested relation objects/arrays declared in `config.relations` are
 * projected with the relation's own `hidden` list. Non-object input
 * passes through unchanged (null previous snapshots, partial payloads).
 */
export function projectSystemRecord<T>(config: any, record: T): T {
  if (!record || typeof record !== "object" || Array.isArray(record)) return record;
  const hidden = systemHiddenFields(config);
  const restricted = systemRestrictedFields(config);
  const out: Record<string, any> = { ...(record as Record<string, any>) };

  for (const key of hidden) delete out[key];
  for (const [fieldName, rule] of restricted) {
    if (!(fieldName in out)) continue;
    if (rule.mask !== undefined) {
      out[fieldName] = typeof rule.mask === "function" ? rule.mask(out[fieldName]) : rule.mask;
    } else {
      delete out[fieldName];
    }
  }

  const relations = config?.relations;
  if (relations) {
    const allRels = [
      ...(relations.one ?? []),
      ...(relations.many ?? []),
      ...(relations.pivots ?? []),
    ];
    for (const rel of allRels) {
      const value = out[rel.name];
      if (value && typeof value === "object") {
        out[rel.name] = Array.isArray(value)
          ? value.map((row: any) => projectSystemRecord(rel, row))
          : projectSystemRecord(rel, value);
      }
    }
  }

  return out as T;
}

/**
 * Exclude/mask sets for audit/outbox diffs: hidden fields are excluded,
 * FLAC-restricted fields are masked (so the diff still records that the
 * field changed, never to what), and the caller's configured
 * exclude/mask sets union in additively.
 */
export function systemDiffSets(
  config: any,
  excludeFields: Set<string>,
  maskFields: Set<string>
): { exclude: Set<string>; mask: Set<string> } {
  const exclude = new Set<string>([...systemHiddenFields(config), ...excludeFields]);
  const mask = new Set<string>([...systemRestrictedFields(config).keys(), ...maskFields]);
  for (const field of exclude) mask.delete(field);
  return { exclude, mask };
}
