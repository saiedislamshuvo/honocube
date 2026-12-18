import { ApiError } from "../utils/errors.js";
import { buildLikeCondition } from "../search/engine.js";

/**
 * Naming-series generation for documents (ERP style numbering), P0.2/H6.
 *
 * Allocation truth: the next number comes from ONE atomic counter
 * statement keyed by (tenant, series) in `honocube_naming_counter`
 * (INSERT ... ON CONFLICT DO UPDATE ... RETURNING on SQLite/D1/
 * PostgreSQL; INSERT ... ON DUPLICATE KEY UPDATE value =
 * LAST_INSERT_ID(value + 1) on MySQL). Concurrent creates can never
 * receive the same number; a failed write may leave a gap, never a
 * duplicate or a reused number. A missing counter table fails loudly
 * with setup guidance — there is no silent LIKE-scan fallback. The
 * legacy scan exists only as the explicit `legacyScan` opt-in (warns;
 * not concurrency-safe).
 *
 * Date tokens resolve in the tenant timezone (namingSeries.timezone,
 * then tenancy timezone, then appContext tenantTimezone/timezone),
 * falling back to UTC — never server-local time.
 */

const warnedLegacy = new Set<string>();

function assertIdentifier(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new ApiError(500, "NAMING_COUNTER_TABLE_INVALID",
      `Invalid naming counter table name "${name}": expected a plain SQL identifier.`);
  }
  return name;
}

async function resolveTimezone(
  config: any, globalConfig: any, appContext: any, tenantKey: string
): Promise<string> {
  let tz: any =
    config.namingSeries?.timezone ??
    globalConfig?.namingSeries?.timezone ??
    globalConfig?.tenancy?.timezone ??
    appContext?.tenantTimezone ??
    appContext?.timezone;
  if (typeof tz === "function") tz = await tz(appContext, tenantKey || null);
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
  } catch {
    throw new ApiError(500, "NAMING_TIMEZONE_INVALID",
      `Invalid IANA timezone "${tz}" configured for naming series date tokens.`);
  }
  return tz;
}

function dateTokens(timezone: string): Record<string, string> {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  const YYYY = get("year");
  return { YYYY, YY: YYYY.slice(-2), MM: get("month"), DD: get("day") };
}

/**
 * The single tenant this write belongs to, for counter keying.
 * An explicit single write tenant (sync-downstream override, or the
 * tenant already stamped on the payload) wins. An unresolved array of
 * tenants is a loud error — numbering under the first tenant silently
 * cross-contaminates series (H6).
 */
function resolveTenantKey(config: any, data: any, tenancy: any): string {
  const tenantField = tenancy?.tenantField ?? "tenantId";
  const stamped = data?.[tenantField];
  if (stamped !== undefined && stamped !== null && stamped !== "" && !Array.isArray(stamped)) {
    return String(stamped);
  }
  if (!tenancy?.isTenancyActive || tenancy?.isBypassed) return "";
  const value = tenancy.tenantVal;
  if (Array.isArray(value)) {
    throw new ApiError(400, "NAMING_TENANT_AMBIGUOUS",
      "Naming series cannot allocate a number for an array of tenants. " +
      "Resolve a single write tenant (the record's tenant) before creating " +
      "numbered documents; numbering under the first tenant would corrupt the series.");
  }
  return value === undefined || value === null ? "" : String(value);
}

function isMissingTableError(err: any): boolean {
  // Driver errors hide the real message in the cause chain
  // (DrizzleQueryError -> LibsqlError -> SqliteError).
  const messages: string[] = [];
  for (let e = err; e; e = e.cause) messages.push(String(e?.message ?? e));
  return /no such table|doesn't exist|does not exist|undefined table|relation .* does not exist|table .* not found/i
    .test(messages.join(" "));
}

async function allocateFromCounterTable(
  tx: any, table: string, tenantKey: string, seriesKey: string
): Promise<number> {
  const dialect = tx.getDialect?.() ?? "sqlite";
  const sql = tx.getSql();
  try {
    if (dialect === "mysql") {
      // LAST_INSERT_ID(expr) makes the allocated value readable from the
      // statement packet itself, so no same-session SELECT is needed.
      // Caveat: this relies on the mysql2 packet insertId; drivers that
      // do not surface it must supply a custom counter port.
      const rows = await tx.queryRaw(sql`
        insert into ${sql.identifier(table)} (tenant_id, series, value)
        values (${tenantKey}, ${seriesKey}, last_insert_id(1))
        on duplicate key update value = last_insert_id(value + 1)`);
      const packet = Array.isArray(rows) ? rows[0] : rows;
      const value = Number(packet?.insertId ?? packet?.value);
      if (!Number.isFinite(value) || value < 1) {
        throw new ApiError(500, "NAMING_COUNTER_FAILED",
          "MySQL naming counter allocation did not return a value via LAST_INSERT_ID. " +
          "Supply a custom namingSeries.counter for this driver.");
      }
      return value;
    }
    const rows = await tx.queryRaw(sql`
      insert into ${sql.identifier(table)} (tenant_id, series, value)
      values (${tenantKey}, ${seriesKey}, 1)
      on conflict (tenant_id, series) do update set value = ${sql.identifier(table)}.value + 1
      returning value`);
    const value = Number(rows?.[0]?.value);
    if (!Number.isFinite(value) || value < 1) {
      throw new ApiError(500, "NAMING_COUNTER_FAILED",
        "Naming counter allocation returned no value.");
    }
    return value;
  } catch (err: any) {
    if (err instanceof ApiError) throw err;
    if (isMissingTableError(err)) {
      throw new ApiError(500, "NAMING_COUNTER_TABLE_MISSING",
        `Naming series requires the atomic counter table "${table}", which does not exist. ` +
        `Create it with the schema factories (declareSqliteNamingCounterTable / ` +
        `declarePostgresNamingCounterTable / declareMysqlNamingCounterTable) or the README ` +
        `DDL, seed it from the numeric maximum already issued (including trashed rows), ` +
        `or configure a custom namingSeries.counter. Refusing to fall back to a ` +
        `non-atomic scan that duplicates numbers under concurrency.`);
    }
    throw err;
  }
}

/** Legacy LIKE scan — explicit opt-in only, warns, not concurrency-safe. */
async function allocateLegacyScan(
  config: any, field: string, prefix: string, suffix: string,
  tenancy: any, tx: any, localSeriesTracker?: Map<string, number>
): Promise<number> {
  const warnKey = `${config.name}:${prefix}`;
  if (!warnedLegacy.has(warnKey)) {
    warnedLegacy.add(warnKey);
    console.warn(
      `[HonoCube] namingSeries.legacyScan is enabled for "${config.name}": ` +
      `numbers are derived by scanning existing codes and CAN duplicate ` +
      `under concurrency. Migrate to the atomic counter table.`
    );
  }
  if (localSeriesTracker?.has(prefix)) {
    const next = localSeriesTracker.get(prefix)! + 1;
    localSeriesTracker.set(prefix, next);
    return next;
  }
  const ops = tx.getOperators();
  const col = tx.getColumn(config.table, field);
  // Escape LIKE wildcards in payload-derived prefixes; include trashed
  // rows (no soft-delete filter) so numbers are never reused; numeric
  // max in JS so pad overflow (99999 -> 100000) cannot stick.
  const conditions: any[] = [buildLikeCondition(
    col, prefix, tx.getSql(), (tx.getDialect?.() as any) ?? "sqlite", "prefix")];
  if (tenancy?.tenantCondition) conditions.push(tenancy.tenantCondition);
  const existing = await tx.findMany(config.table, { where: ops.and(...conditions) });
  let max = 0;
  for (const row of existing ?? []) {
    const raw = String(row[field] ?? "");
    if (!raw.startsWith(prefix)) continue;
    let numPart = raw.slice(prefix.length);
    if (suffix && numPart.endsWith(suffix)) numPart = numPart.slice(0, -suffix.length);
    const parsed = parseInt(numPart, 10);
    if (!Number.isNaN(parsed) && parsed > max) max = parsed;
  }
  const next = max + 1;
  localSeriesTracker?.set(prefix, next);
  return next;
}

export async function generateSeriesNumber(
  config: any,
  globalConfig: any,
  data: any,
  appContext: any,
  tenancy: any,
  tx: any,
  localSeriesTracker?: Map<string, number>
): Promise<string> {
  if (!config.namingSeries) return "";
  const { field, pattern, counter } = config.namingSeries;

  const rawPattern = typeof pattern === "function"
    ? await pattern(appContext, data)
    : pattern;

  const tenantKey = resolveTenantKey(config, data, tenancy);
  const timezone = await resolveTimezone(config, globalConfig, appContext, tenantKey);
  const tokens = dateTokens(timezone);
  let resolved = rawPattern
    .replace(/\{YYYY\}|\.YYYY\./g, tokens.YYYY)
    .replace(/\{YY\}|\.YY\./g, tokens.YY)
    .replace(/\{MM\}|\.MM\./g, tokens.MM)
    .replace(/\{DD\}|\.DD\./g, tokens.DD);

  if (resolved.includes("{tenantId}") || resolved.includes(".tenantId.")) {
    resolved = resolved
      .replace(/\{tenantId\}/g, tenantKey)
      .replace(/\.tenantId\./g, tenantKey);
  }

  resolved = resolved.replace(/\{([a-zA-Z0-9_]+)\}/g, (match: string, key: string) => {
    if (/^#+$/.test(key)) return match;
    return data[key] !== undefined && data[key] !== null ? String(data[key]) : "";
  });

  const counterMatch = resolved.match(/(\.?\{#+}\.?|\.?#+\.?)/);
  let prefix: string;
  let suffix: string;
  let padLength = 5;
  if (counterMatch && counterMatch.index !== undefined) {
    prefix = resolved.slice(0, counterMatch.index);
    suffix = resolved.slice(counterMatch.index + counterMatch[0].length);
    const hashCount = counterMatch[0].replace(/[^#]/g, "").length;
    if (hashCount > 0) padLength = hashCount;
  } else {
    prefix = resolved;
    suffix = "";
  }

  const activeCounter = counter ?? globalConfig?.namingSeries?.counter;
  const legacyScan = config.namingSeries.legacyScan ?? globalConfig?.namingSeries?.legacyScan;
  let nextNum: number;
  if (activeCounter) {
    nextNum = await activeCounter.getNext(prefix, tenantKey || undefined, tx);
  } else if (legacyScan) {
    nextNum = await allocateLegacyScan(config, field, prefix, suffix, tenancy, tx, localSeriesTracker);
  } else {
    const table = assertIdentifier(
      config.namingSeries.counterTable ??
      globalConfig?.namingSeries?.counterTable ??
      globalConfig?.atomicity?.namingCounterTable ??
      "honocube_naming_counter"
    );
    // Series key: resolved prefix (+ suffix), so period/payload tokens
    // already partition the counter. The local tracker is deliberately
    // NOT consulted: local increments would collide with concurrent
    // allocations from the atomic counter.
    const seriesKey = suffix ? `${prefix}\n${suffix}` : prefix;
    nextNum = await allocateFromCounterTable(tx, table, tenantKey, seriesKey);
  }

  return `${prefix}${String(nextNum).padStart(padLength, "0")}${suffix}`;
}
