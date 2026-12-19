/**
 * SQLite / Cloudflare D1 factories for Honocube's opt-in tables (P0.2).
 *
 * The kernel owns no schema by default; these tables exist only when a
 * deployment opts into the features that need them:
 *
 * - `honocube_write_guard` — required for CAS-bearing writes on batch
 *   drivers without interactive transactions (D1, neon-http) when
 *   `atomicity: { writeGuard: true }` is configured. One guard row is
 *   inserted (and removed) inside each guarded batch; `CHECK (ok = 1)`
 *   makes a CAS mismatch abort and roll back the whole batch.
 * - `honocube_naming_counter` — required by naming series (unless a
 *   custom counter port or the explicit legacy-scan opt-in is used).
 *   Keyed by (tenant_id, series); allocation is a single atomic
 *   INSERT ... ON CONFLICT/DUPLICATE KEY statement, so concurrent
 *   creates can never receive the same number. Gaps after a failed
 *   write are expected; duplicates/reuse are not.
 * - `honocube_idempotency` — backing table for the shipped
 *   `createSqliteIdempotencyStorage` (the shared-store implementation
 *   of the contracts `IdempotencyStorage` claim port). Keyed by the
 *   actor/tenant-scoped idempotency key; claim is a single atomic
 *   upsert that reclaims only expired rows.
 *
 * Create the tables with your migration tool using these factories (or
 * the equivalent DDL in the README "Atomicity" / "Idempotency storage"
 * sections). Before upgrading an existing naming series, seed the
 * counter from the numeric maximum already issued — including
 * soft-deleted/trashed rows — e.g.:
 *
 *   SELECT MAX(CAST(substr(code, 5) AS INTEGER)) FROM invoices; -- incl. trashed
 *
 * then call the seed helper below (or run the equivalent upsert).
 */
import { sqliteTable, text, integer, primaryKey, check, index } from "drizzle-orm/sqlite-core";
import { errorChainMatches } from "../utils/errors.js";
import { sql, param } from "drizzle-orm";
import type {
  IdempotencyRecord,
  IdempotencyStorage,
} from "@honocube/contracts";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertTableIdentifier(name: string): string {
  if (!IDENTIFIER.test(name)) {
    throw new Error(`Invalid table name "${name}": expected a plain SQL identifier.`);
  }
  return name;
}

export function declareSqliteWriteGuardTable(name = "honocube_write_guard") {
  return sqliteTable(name, {
    id: text("id").primaryKey(),
    ok: integer("ok").notNull(),
  }, (t) => [check("honocube_write_guard_ok", sql`${t.ok} = 1`)]);
}

export function declareSqliteNamingCounterTable(name = "honocube_naming_counter") {
  return sqliteTable(name, {
    tenantId: text("tenant_id").notNull().default(""),
    series: text("series").notNull(),
    value: integer("value").notNull().default(0),
  }, (t) => [primaryKey({ columns: [t.tenantId, t.series] })]);
}

/**
 * Seeds (raises) a naming counter floor. Never lowers an existing
 * counter, so re-running a seed cannot cause number reuse. `executor`
 * is a Honocube adapter (queryRaw/execute) or a Drizzle db
 * (run/execute/all). `series` is the stored series key: the resolved
 * pattern prefix (plus suffix when the pattern has one).
 */
export async function seedSqliteNamingCounter(
  executor: any,
  seed: { tenantId?: string; series: string; value: number; table?: string }
): Promise<void> {
  const table = assertTableIdentifier(seed.table ?? "honocube_naming_counter");
  // Values are bound through the sql template, never interpolated.
  const bound = sql`insert into ${sql.identifier(table)} (tenant_id, series, value)
    values (${seed.tenantId ?? ""}, ${seed.series}, ${seed.value})`;
  const run = executor?.queryRaw ?? executor?.execute ?? executor?.run ?? executor?.all;
  if (typeof run !== "function") {
    throw new Error("Seed executor must be a Honocube adapter or Drizzle db (queryRaw/execute/run).");
  }
  try {
    await run.call(executor, bound);
  } catch (err: any) {
    // Unique conflict: raise the floor with an UPDATE instead. Walk
    // the cause chain \u2014 drivers wrap the real message, and matching
    // only err.message rethrew genuine conflicts as failures.
    if (!errorChainMatches(err, /unique|duplicate|conflict|primary/i)) throw err;
    const update = sql`update ${sql.identifier(table)} set value = case when value < ${seed.value} then ${seed.value} else value end
      where tenant_id = ${seed.tenantId ?? ""} and series = ${seed.series}`;
    await run.call(executor, update);
  }
}

// ---------------------------------------------------------------------------
// Shipped SQLite/D1 idempotency storage (contracts IdempotencyStorage port)
// ---------------------------------------------------------------------------

/**
 * Declares the idempotency table for `createSqliteIdempotencyStorage`.
 * Include it in your Drizzle schema/migrations (or run the equivalent
 * DDL from the README); the store never creates tables itself — the
 * kernel owns no schema unless a deployment opts in. The expiry index
 * backs `cleanupExpired` and expired-row reclaim scans.
 */
export function declareSqliteIdempotencyTable(name = "honocube_idempotency") {
  assertTableIdentifier(name);
  return sqliteTable(name, {
    key: text("key").primaryKey(),
    fingerprint: text("fingerprint").notNull(),
    status: text("status").notNull(), // 'in_flight' | 'completed'
    claimToken: text("claim_token"),
    responseStatus: integer("response_status"),
    responseHeaders: text("response_headers"), // JSON text
    responseBody: text("response_body"), // JSON text (string bodies stay strings)
    createdAt: integer("created_at").notNull(), // epoch ms
    expiresAt: integer("expires_at").notNull(), // epoch ms; lease in-flight, TTL completed
  }, (t) => [index(`${name}_expires_at_idx`).on(t.expiresAt)]);
}

export type SqliteIdempotencyTable = ReturnType<typeof declareSqliteIdempotencyTable>;

/**
 * Executor shapes the store can run statements on, mirroring the naming
 * seed helper's pattern:
 * - a Honocube adapter (`queryRaw`, preferred, or `execute`),
 * - a Drizzle SQLite db (`all`, preferred, or `run`/`execute`), or
 * - a D1-shaped binding (`prepare(sql).bind(...params).all()`), e.g. a
 *   Cloudflare D1 database handle. The D1 shape is exercised in tests
 *   against a fake over libSQL; no live-D1 conformance is claimed.
 * A getter returning any of these (sync or async) is also accepted, for
 * deployments where the handle is only reachable lazily.
 */
export interface SqliteIdempotencyExecutor {
  prepare?: (sqlText: string) => any;
  queryRaw?: (query: unknown) => Promise<any> | any;
  all?: (query: unknown) => Promise<any> | any;
  run?: (query: unknown) => Promise<any> | any;
  execute?: (query: unknown) => Promise<any> | any;
}

export interface SqliteIdempotencyStorageOptions {
  /** Table name (plain SQL identifier). Default `honocube_idempotency`. */
  table?: string;
  /** Clock override (epoch ms), mainly for tests. Default `Date.now`. */
  now?: () => number;
}

export interface SqliteIdempotencyStorage extends IdempotencyStorage {
  /** Deletes every expired row; returns how many were removed. Run periodically to bound table growth. */
  cleanupExpired(): Promise<number>;
}

/** Raw SQL fragment spliced into a statement (never a bound value). */
class RawSql {
  constructor(readonly text: string) {}
}

interface Statement {
  text: string;
  params: unknown[];
  drizzle: unknown;
}

/**
 * Builds one statement in both forms from a single source: `?`-placeholder
 * text + params for a D1-shaped `prepare/bind` executor, and a Drizzle
 * `sql` object (values bound via `param()`, which — unlike a bare string
 * interpolation — always binds strings instead of splicing them) for an
 * adapter/Drizzle executor. Only `RawSql` fragments (the validated,
 * quoted table identifier) are spliced; every value is bound.
 */
function statement(strings: TemplateStringsArray, ...values: unknown[]): Statement {
  let text = strings[0] ?? "";
  const params: unknown[] = [];
  const chunks: any[] = [sql.raw(text)];
  values.forEach((value, i) => {
    if (value instanceof RawSql) {
      text += value.text;
      chunks.push(sql.raw(value.text));
    } else {
      text += "?";
      params.push(value ?? null);
      chunks.push(param(value ?? null));
    }
    const tail = strings[i + 1] ?? "";
    text += tail;
    chunks.push(sql.raw(tail));
  });
  return { text, params, drizzle: sql.join(chunks, sql``) };
}

interface ExecResult {
  rows: any[];
  changes: number | null;
}

/** Normalizes adapter/Drizzle/D1 result packets to rows + affected count. */
function normalizeResult(raw: any): ExecResult {
  if (Array.isArray(raw)) return { rows: raw, changes: null };
  if (raw == null) return { rows: [], changes: null };
  const changes =
    typeof raw.meta?.changes === "number" ? raw.meta.changes
    : typeof raw.rowsAffected === "number" ? raw.rowsAffected
    : typeof raw.changes === "number" ? raw.changes
    : null;
  if (Array.isArray(raw.results)) return { rows: raw.results, changes };
  if (Array.isArray(raw.rows)) return { rows: raw.rows, changes };
  return { rows: changes === null ? [raw] : [], changes };
}

/** A mutation landed when RETURNING produced a row or the packet reports changes. */
function landed(result: ExecResult): boolean {
  return result.rows.length > 0 || (result.changes ?? 0) > 0;
}

function encodeBody(body: unknown): string | null {
  if (body === undefined) return null;
  // JSON text for every body kind, so a string body round-trips as a
  // string and an object body as an object (never conflated).
  return JSON.stringify(body) ?? null;
}

function decodeBody(textValue: unknown): unknown {
  if (textValue == null) return undefined;
  const raw = String(textValue);
  try {
    return JSON.parse(raw);
  } catch {
    // Rows written by a hand-rolled store following the old reference
    // SQL may hold a raw text body; surface it as the string it is.
    return raw;
  }
}

function encodeHeaders(headers: Record<string, string> | undefined): string | null {
  return headers === undefined ? null : JSON.stringify(headers);
}

function decodeHeaders(textValue: unknown): Record<string, string> | undefined {
  if (textValue == null) return undefined;
  try {
    const parsed = JSON.parse(String(textValue));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) headers[k] = String(v);
    return headers;
  } catch {
    return undefined;
  }
}

function rowToRecord(row: any): IdempotencyRecord {
  const record: IdempotencyRecord = {
    status: row.status === "completed" ? "completed" : "in_flight",
    fingerprint: String(row.fingerprint),
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
  };
  if (row.claim_token != null) record.claimToken = String(row.claim_token);
  if (row.response_status != null) {
    record.response = {
      status: Number(row.response_status),
      headers: decodeHeaders(row.response_headers),
      body: decodeBody(row.response_body),
    };
  }
  return record;
}

/**
 * Shipped shared idempotency storage over SQLite/D1, implementing the
 * atomic claim port: two instances (or isolates) sharing one database
 * cannot both execute the same key.
 *
 * Semantics (matching the in-memory store and the README reference SQL;
 * a row is expired when `expires_at <= now`):
 * - `claim` is one atomic upsert that inserts fresh or reclaims only an
 *   expired in-flight lease / expired completed record; otherwise it
 *   returns `{ acquired: false, existing }` with the live record.
 * - `complete` is owner-only (`key` + `claim_token` + still in-flight
 *   and unexpired) and caches 2xx only; a non-2xx response releases the
 *   claim and returns false so the key can retry.
 * - `release` is owner-only and in-flight-only, so a stale owner whose
 *   lease was reclaimed can neither complete over nor delete the new
 *   owner's record, and a completed replay record is never released.
 * - `get` hides expired rows. `set` upserts unconditionally (legacy
 *   port surface), honouring `record.expiresAt` or `now + ttlMs`.
 *
 * The table must already exist — declare it with
 * `declareSqliteIdempotencyTable` in your migrations or run the README
 * DDL. A missing table fails loudly on first use; there is no silent
 * in-memory fallback, so this store satisfies the workers/node-multi
 * fail-fast policy (it is not memory-tagged).
 */
export function createSqliteIdempotencyStorage(
  executor:
    | SqliteIdempotencyExecutor
    | (() => SqliteIdempotencyExecutor | Promise<SqliteIdempotencyExecutor>),
  options: SqliteIdempotencyStorageOptions = {}
): SqliteIdempotencyStorage {
  const table = assertTableIdentifier(options.table ?? "honocube_idempotency");
  const T = new RawSql(`"${table}"`);
  const now = options.now ?? (() => Date.now());

  const assertExecutor = (candidate: any): SqliteIdempotencyExecutor => {
    if (
      !candidate ||
      (typeof candidate.prepare !== "function" &&
        typeof candidate.queryRaw !== "function" &&
        typeof candidate.all !== "function" &&
        typeof candidate.run !== "function" &&
        typeof candidate.execute !== "function")
    ) {
      throw new Error(
        "Idempotency executor must be a Honocube adapter (queryRaw/execute), " +
        "a Drizzle SQLite db (all/run/execute), or a D1-shaped binding (prepare/bind)."
      );
    }
    return candidate;
  };
  if (typeof executor !== "function") assertExecutor(executor);

  const exec = async (stmt: Statement): Promise<ExecResult> => {
    const resolved = assertExecutor(
      typeof executor === "function" ? await executor() : executor
    );
    if (typeof resolved.prepare === "function") {
      const prepared = resolved.prepare(stmt.text);
      const hasBind = typeof prepared?.bind === "function";
      const bound = hasBind ? prepared.bind(...stmt.params) : prepared;
      const args = hasBind ? [] : stmt.params;
      if (typeof bound?.all === "function") return normalizeResult(await bound.all(...args));
      if (typeof bound?.run === "function") return normalizeResult(await bound.run(...args));
      throw new Error("D1-shaped idempotency executor: prepare(sql).bind(...params) must expose all() or run().");
    }
    const run = resolved.queryRaw ?? resolved.all ?? resolved.run ?? resolved.execute;
    return normalizeResult(await run!.call(resolved, stmt.drizzle));
  };

  const selectLive = async (key: string, at: number): Promise<IdempotencyRecord | null> => {
    const { rows } = await exec(statement`
      select "key", fingerprint, status, claim_token, response_status,
             response_headers, response_body, created_at, expires_at
      from ${T} where "key" = ${key} and expires_at > ${at}`);
    return rows.length > 0 ? rowToRecord(rows[0]) : null;
  };

  const releaseOwned = async (key: string, claimToken: string): Promise<boolean> => {
    const result = await exec(statement`
      delete from ${T}
      where "key" = ${key} and claim_token = ${claimToken} and status = 'in_flight'
      returning "key"`);
    return landed(result);
  };

  return {
    async claim(key, record) {
      // One atomic statement per attempt. The retry only covers the
      // race where the live row vanished (released/cleaned) between a
      // refused upsert and the follow-up select.
      for (let attempt = 0; attempt < 3; attempt++) {
        const at = now();
        const result = await exec(statement`
          insert into ${T}
            ("key", fingerprint, status, claim_token, response_status,
             response_headers, response_body, created_at, expires_at)
          values (${key}, ${record.fingerprint}, 'in_flight', ${record.claimToken ?? null},
                  null, null, null, ${record.createdAt}, ${record.expiresAt})
          on conflict("key") do update set
            fingerprint = excluded.fingerprint,
            status = 'in_flight',
            claim_token = excluded.claim_token,
            response_status = null,
            response_headers = null,
            response_body = null,
            created_at = excluded.created_at,
            expires_at = excluded.expires_at
          where ${T}.expires_at <= ${at}
          returning "key"`);
        if (landed(result)) return { acquired: true };
        const existing = await selectLive(key, at);
        if (existing) return { acquired: false, existing };
      }
      return { acquired: false, existing: null };
    },

    async complete(key, claimToken, record) {
      const status = record.response?.status;
      if (!record.response || status === undefined || status < 200 || status >= 300) {
        // Cache 2xx only — a cached 4xx/5xx would replay forever.
        await releaseOwned(key, claimToken);
        return false;
      }
      const result = await exec(statement`
        update ${T} set
          fingerprint = ${record.fingerprint},
          status = 'completed',
          response_status = ${status},
          response_headers = ${encodeHeaders(record.response.headers)},
          response_body = ${encodeBody(record.response.body)},
          created_at = ${record.createdAt},
          expires_at = ${record.expiresAt}
        where "key" = ${key} and claim_token = ${claimToken}
          and status = 'in_flight' and expires_at > ${now()}
        returning "key"`);
      return landed(result);
    },

    release: releaseOwned,

    async get(key) {
      return selectLive(key, now());
    },

    async set(key, record, ttlMs) {
      const expiresAt = record.expiresAt || now() + ttlMs;
      await exec(statement`
        insert into ${T}
          ("key", fingerprint, status, claim_token, response_status,
           response_headers, response_body, created_at, expires_at)
        values (${key}, ${record.fingerprint}, ${record.status},
                ${record.claimToken ?? null},
                ${record.response?.status ?? null},
                ${encodeHeaders(record.response?.headers)},
                ${encodeBody(record.response?.body)},
                ${record.createdAt}, ${expiresAt})
        on conflict("key") do update set
          fingerprint = excluded.fingerprint,
          status = excluded.status,
          claim_token = excluded.claim_token,
          response_status = excluded.response_status,
          response_headers = excluded.response_headers,
          response_body = excluded.response_body,
          created_at = excluded.created_at,
          expires_at = excluded.expires_at
        returning "key"`);
    },

    async delete(key) {
      await exec(statement`delete from ${T} where "key" = ${key} returning "key"`);
    },

    async clear() {
      await exec(statement`delete from ${T} returning "key"`);
    },

    async cleanupExpired() {
      const result = await exec(statement`
        delete from ${T} where expires_at <= ${now()} returning "key"`);
      return result.rows.length > 0 ? result.rows.length : (result.changes ?? 0);
    },
  };
}
