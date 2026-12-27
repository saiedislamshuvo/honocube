/**
 * Shipped SQL idempotency storage for every dialect (table-ports
 * Phase 1), implementing the contracts `IdempotencyStorage` atomic
 * claim port. One implementation, dialect-shaped statements:
 *
 * - SQLite/D1 + PostgreSQL: claim is a single
 *   `INSERT ... ON CONFLICT (key) DO UPDATE ... WHERE expires_at <= now
 *   RETURNING key` upsert.
 * - MySQL: claim is `INSERT ... ON DUPLICATE KEY UPDATE col =
 *   IF(expires_at <= ?, VALUES(col), col)` (conditional reclaim; no
 *   RETURNING in MySQL), verified by reading back the claim token.
 *   The key column is `varchar(191)` (indexed-string rule), so keys
 *   longer than 191 chars are stored as `honocube-sha256:<hex>`
 *   (Web Crypto SHA-256); short keys are stored verbatim. Keys that
 *   literally start with the reserved prefix are hashed too, keeping
 *   the two namespaces disjoint.
 *
 * Semantics are identical on every dialect (matching the in-memory
 * store; a row is expired when `expires_at <= now`):
 * - `claim` inserts fresh or reclaims only an expired in-flight lease
 *   / expired completed record; otherwise `{ acquired: false, existing }`.
 * - `complete` is owner-only (key + claim token + still in-flight and
 *   unexpired) and caches 2xx only; non-2xx releases and returns false.
 * - `release` is owner-only and in-flight-only.
 * - `get` hides expired rows. `set` upserts unconditionally (legacy
 *   port surface).
 *
 * The table must already exist — declare it with the dialect factory
 * (`declareSqliteIdempotencyTable` / `declarePostgresIdempotencyTable`
 * / `declareMysqlIdempotencyTable`), copy the gist from the
 * feature-tables guide into your migration, or pass your own table
 * object with a `columns` mapping for renamed columns. The store
 * never creates tables and has no silent in-memory fallback, so it
 * satisfies the workers/node-multi fail-fast policy.
 */
import type {
  ColumnMapping,
  ColumnTransforms,
  IdempotencyRecord,
  IdempotencyStorage,
  TableAdapterOptions,
  TableDialect,
} from "@honocube/contracts";
import {
  assertExecutorInput,
  execStatement,
  landed,
  resolveTableShape,
  statementBuilder,
  type ResolvedTableShape,
  type Statement,
  type TableExecutor,
  type TableExecutorInput,
} from "./table-executor.js";

export type IdempotencyField =
  | "key"
  | "fingerprint"
  | "status"
  | "claimToken"
  | "responseStatus"
  | "responseHeaders"
  | "responseBody"
  | "createdAt"
  | "expiresAt";

export const IDEMPOTENCY_FIELDS: readonly IdempotencyField[] = [
  "key",
  "fingerprint",
  "status",
  "claimToken",
  "responseStatus",
  "responseHeaders",
  "responseBody",
  "createdAt",
  "expiresAt",
];

const CANONICAL_SQL_NAMES: Record<IdempotencyField, string> = {
  key: "key",
  fingerprint: "fingerprint",
  status: "status",
  claimToken: "claim_token",
  responseStatus: "response_status",
  responseHeaders: "response_headers",
  responseBody: "response_body",
  createdAt: "created_at",
  expiresAt: "expires_at",
};

export interface IdempotencyStorageOptions<TTable = any> {
  /**
   * Your table object (typed path; enables `columns` mapping), or a
   * plain table name assuming canonical column names.
   * Default `idempotency_keys`.
   */
  table?: string | TTable;
  /** Canonical field -> JS property name on `table`, for renamed columns. */
  columns?: ColumnMapping<IdempotencyField>;
  /** Optional prefix for the default/string table name. Default: none. */
  tablePrefix?: string;
  /** Per-field value transformers for differing storage shapes. */
  transforms?: ColumnTransforms<IdempotencyField>;
  /** Clock override (epoch ms), mainly for tests. Default `Date.now`. */
  now?: () => number;
}

/** Options-object form: `{ db, table, columns, transforms, now }`. */
export interface IdempotencyAdapterOptions<TDb = any, TTable = any>
  extends Omit<
    TableAdapterOptions<TDb, TTable, IdempotencyField>,
    "table"
  > {
  table?: string | TTable;
  now?: () => number;
}

export interface SqlIdempotencyStorage extends IdempotencyStorage {
  /** Deletes every expired row; returns how many were removed. Run periodically to bound table growth. */
  cleanupExpired(): Promise<number>;
}

const MYSQL_KEY_LIMIT = 191;
const MYSQL_HASH_PREFIX = "honocube-sha256:";

async function storageKey(dialect: TableDialect, key: string): Promise<string> {
  if (dialect !== "mysql") return key;
  if (key.length <= MYSQL_KEY_LIMIT && !key.startsWith(MYSQL_HASH_PREFIX)) {
    return key;
  }
  const cryptoObj = (globalThis as any).crypto;
  if (!cryptoObj?.subtle) {
    throw new Error(
      "Web Crypto API (crypto.subtle) is required to hash over-long " +
        "MySQL idempotency keys and is not available in this environment."
    );
  }
  const digest = await cryptoObj.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key)
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `${MYSQL_HASH_PREFIX}${hex}`;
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

function encodeHeaders(
  headers: Record<string, string> | undefined
): string | null {
  return headers === undefined ? null : JSON.stringify(headers);
}

function decodeHeaders(
  textValue: unknown
): Record<string, string> | undefined {
  if (textValue == null) return undefined;
  try {
    const parsed = JSON.parse(String(textValue));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) headers[k] = String(v);
    return headers;
  } catch {
    return undefined;
  }
}

export function createSqlIdempotencyStorage(
  dialect: TableDialect,
  executor: TableExecutorInput,
  options: IdempotencyStorageOptions = {}
): SqlIdempotencyStorage {
  const owner = `${dialect} idempotency storage`;
  assertExecutorInput(executor, owner);
  const shape: ResolvedTableShape<IdempotencyField> = resolveTableShape(
    dialect,
    owner,
    IDEMPOTENCY_FIELDS,
    CANONICAL_SQL_NAMES,
    "idempotency_keys",
    options
  );
  const now = options.now ?? (() => Date.now());
  const stmt = statementBuilder(dialect);
  const T = shape.tableIdent;
  const col = (field: IdempotencyField) => shape.columnIdent(field);
  // MySQL has no RETURNING; other dialects use it to prove a mutation landed.
  const returningFrag =
    dialect === "mysql" ? stmt`` : stmt` returning ${col("key")}`;

  const exec = (statement: Statement) => execStatement(executor, statement, owner);

  const rowToRecord = (rawRow: any): IdempotencyRecord => {
    const row = shape.fromDbRow(rawRow);
    const get = (field: IdempotencyField) => row[shape.sqlName(field)];
    const record: IdempotencyRecord = {
      status: get("status") === "completed" ? "completed" : "in_flight",
      fingerprint: String(get("fingerprint")),
      createdAt: Number(get("createdAt")),
      expiresAt: Number(get("expiresAt")),
    };
    if (get("claimToken") != null) record.claimToken = String(get("claimToken"));
    if (get("responseStatus") != null) {
      record.response = {
        status: Number(get("responseStatus")),
        headers: decodeHeaders(get("responseHeaders")),
        body: decodeBody(get("responseBody")),
      };
    }
    return record;
  };

  const selectLive = async (
    key: string,
    at: number
  ): Promise<IdempotencyRecord | null> => {
    const { rows } = await exec(stmt`
      select ${col("key")}, ${col("fingerprint")}, ${col("status")},
             ${col("claimToken")}, ${col("responseStatus")},
             ${col("responseHeaders")}, ${col("responseBody")},
             ${col("createdAt")}, ${col("expiresAt")}
      from ${T} where ${col("key")} = ${key} and ${col("expiresAt")} > ${at}`);
    return rows.length > 0 ? rowToRecord(rows[0]) : null;
  };

  const releaseOwned = async (
    key: string,
    claimToken: string
  ): Promise<boolean> => {
    const stored = await storageKey(dialect, key);
    const result = await exec(stmt`
      delete from ${T}
      where ${col("key")} = ${stored} and ${col("claimToken")} = ${claimToken}
        and ${col("status")} = 'in_flight'${returningFrag}`);
    return landed(result);
  };

  /** Canonical-field values for one row, transformers applied. */
  const rowValues = (
    storedKey: string,
    record: IdempotencyRecord,
    expiresAt: number
  ) =>
    shape.toDbValues({
      key: storedKey,
      fingerprint: record.fingerprint,
      status: record.status,
      claimToken: record.claimToken ?? null,
      responseStatus: record.response?.status ?? null,
      responseHeaders: encodeHeaders(record.response?.headers),
      responseBody: encodeBody(record.response?.body),
      createdAt: record.createdAt,
      expiresAt,
    });

  return {
    async claim(key, record) {
      const stored = await storageKey(dialect, key);
      // One atomic statement per attempt. The retry only covers the
      // race where the live row vanished (released/cleaned) between a
      // refused upsert and the follow-up select.
      for (let attempt = 0; attempt < 3; attempt++) {
        const at = now();
        const v = shape.toDbValues({
          key: stored,
          fingerprint: record.fingerprint,
          status: "in_flight",
          claimToken: record.claimToken ?? null,
          responseStatus: null,
          responseHeaders: null,
          responseBody: null,
          createdAt: record.createdAt,
          expiresAt: record.expiresAt,
        });
        let acquired: boolean;
        if (dialect === "mysql") {
          // Conditional reclaim: every column updates only when the
          // existing row is expired; otherwise the row is untouched.
          // VALUES() is deprecated in MySQL 8.0.20+ but remains the
          // MariaDB-compatible form; the alias form is MySQL-only.
          const ifExpired = (field: IdempotencyField) =>
            stmt`${col(field)} = if(${col("expiresAt")} <= ${at}, values(${col(field)}), ${col(field)})`;
          await exec(stmt`
            insert into ${T}
              (${col("key")}, ${col("fingerprint")}, ${col("status")},
               ${col("claimToken")}, ${col("responseStatus")},
               ${col("responseHeaders")}, ${col("responseBody")},
               ${col("createdAt")}, ${col("expiresAt")})
            values (${v.key}, ${v.fingerprint}, ${v.status}, ${v.claimToken},
                    ${v.responseStatus}, ${v.responseHeaders}, ${v.responseBody},
                    ${v.createdAt}, ${v.expiresAt})
            on duplicate key update
              ${ifExpired("fingerprint")}, ${ifExpired("status")},
              ${ifExpired("claimToken")}, ${ifExpired("responseStatus")},
              ${ifExpired("responseHeaders")}, ${ifExpired("responseBody")},
              ${ifExpired("createdAt")}, ${ifExpired("expiresAt")}`);
          // MySQL has no RETURNING; the claim token is unique per
          // claim, so reading it back proves ownership. (Packet
          // affectedRows is driver-flag dependent and not trusted.)
          const { rows } = await exec(stmt`
            select ${col("claimToken")} as claim_token from ${T}
            where ${col("key")} = ${stored}`);
          const ownerToken = rows[0]
            ? shape.fromDbRow(rows[0])[shape.sqlName("claimToken")] ??
              rows[0].claim_token
            : undefined;
          acquired =
            record.claimToken != null &&
            String(ownerToken) === String(record.claimToken);
        } else {
          const result = await exec(stmt`
            insert into ${T}
              (${col("key")}, ${col("fingerprint")}, ${col("status")},
               ${col("claimToken")}, ${col("responseStatus")},
               ${col("responseHeaders")}, ${col("responseBody")},
               ${col("createdAt")}, ${col("expiresAt")})
            values (${v.key}, ${v.fingerprint}, ${v.status}, ${v.claimToken},
                    ${v.responseStatus}, ${v.responseHeaders}, ${v.responseBody},
                    ${v.createdAt}, ${v.expiresAt})
            on conflict (${col("key")}) do update set
              ${col("fingerprint")} = excluded.${col("fingerprint")},
              ${col("status")} = 'in_flight',
              ${col("claimToken")} = excluded.${col("claimToken")},
              ${col("responseStatus")} = null,
              ${col("responseHeaders")} = null,
              ${col("responseBody")} = null,
              ${col("createdAt")} = excluded.${col("createdAt")},
              ${col("expiresAt")} = excluded.${col("expiresAt")}
            where ${T}.${col("expiresAt")} <= ${at}
            returning ${col("key")}`);
          acquired = landed(result);
        }
        if (acquired) return { acquired: true };
        const existing = await selectLive(stored, at);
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
      const stored = await storageKey(dialect, key);
      const v = shape.toDbValues({
        fingerprint: record.fingerprint,
        responseHeaders: encodeHeaders(record.response.headers),
        responseBody: encodeBody(record.response.body),
      });
      const result = await exec(stmt`
        update ${T} set
          ${col("fingerprint")} = ${v.fingerprint},
          ${col("status")} = 'completed',
          ${col("responseStatus")} = ${status},
          ${col("responseHeaders")} = ${v.responseHeaders},
          ${col("responseBody")} = ${v.responseBody},
          ${col("createdAt")} = ${record.createdAt},
          ${col("expiresAt")} = ${record.expiresAt}
        where ${col("key")} = ${stored} and ${col("claimToken")} = ${claimToken}
          and ${col("status")} = 'in_flight' and ${col("expiresAt")} > ${now()}${returningFrag}`);
      return landed(result);
    },

    release: releaseOwned,

    async get(key) {
      return selectLive(await storageKey(dialect, key), now());
    },

    async set(key, record, ttlMs) {
      const stored = await storageKey(dialect, key);
      const expiresAt = record.expiresAt || now() + ttlMs;
      const v = rowValues(stored, record, expiresAt);
      if (dialect === "mysql") {
        const assign = (field: IdempotencyField) =>
          stmt`${col(field)} = values(${col(field)})`;
        await exec(stmt`
          insert into ${T}
            (${col("key")}, ${col("fingerprint")}, ${col("status")},
             ${col("claimToken")}, ${col("responseStatus")},
             ${col("responseHeaders")}, ${col("responseBody")},
             ${col("createdAt")}, ${col("expiresAt")})
          values (${v.key}, ${v.fingerprint}, ${v.status}, ${v.claimToken},
                  ${v.responseStatus}, ${v.responseHeaders}, ${v.responseBody},
                  ${v.createdAt}, ${v.expiresAt})
          on duplicate key update
            ${assign("fingerprint")}, ${assign("status")},
            ${assign("claimToken")}, ${assign("responseStatus")},
            ${assign("responseHeaders")}, ${assign("responseBody")},
            ${assign("createdAt")}, ${assign("expiresAt")}`);
        return;
      }
      await exec(stmt`
        insert into ${T}
          (${col("key")}, ${col("fingerprint")}, ${col("status")},
           ${col("claimToken")}, ${col("responseStatus")},
           ${col("responseHeaders")}, ${col("responseBody")},
           ${col("createdAt")}, ${col("expiresAt")})
        values (${v.key}, ${v.fingerprint}, ${v.status}, ${v.claimToken},
                ${v.responseStatus}, ${v.responseHeaders}, ${v.responseBody},
                ${v.createdAt}, ${v.expiresAt})
        on conflict (${col("key")}) do update set
          ${col("fingerprint")} = excluded.${col("fingerprint")},
          ${col("status")} = excluded.${col("status")},
          ${col("claimToken")} = excluded.${col("claimToken")},
          ${col("responseStatus")} = excluded.${col("responseStatus")},
          ${col("responseHeaders")} = excluded.${col("responseHeaders")},
          ${col("responseBody")} = excluded.${col("responseBody")},
          ${col("createdAt")} = excluded.${col("createdAt")},
          ${col("expiresAt")} = excluded.${col("expiresAt")}
        returning ${col("key")}`);
    },

    async delete(key) {
      const stored = await storageKey(dialect, key);
      await exec(stmt`delete from ${T} where ${col("key")} = ${stored}${returningFrag}`);
    },

    async clear() {
      await exec(stmt`delete from ${T}${returningFrag}`);
    },

    async cleanupExpired() {
      const result = await exec(
        stmt`delete from ${T} where ${col("expiresAt")} <= ${now()}${returningFrag}`
      );
      return result.rows.length > 0 ? result.rows.length : (result.changes ?? 0);
    },
  };
}

/**
 * Normalizes the two creator call shapes — `(executor, options)` and
 * `({ db, table, columns, transforms, now })` — into executor+options.
 */
export function normalizeIdempotencyArgs(
  executorOrOptions: TableExecutorInput | IdempotencyAdapterOptions,
  options: IdempotencyStorageOptions = {}
): { executor: TableExecutorInput; options: IdempotencyStorageOptions } {
  if (
    executorOrOptions &&
    typeof executorOrOptions === "object" &&
    "db" in executorOrOptions
  ) {
    const { db, ...rest } = executorOrOptions as IdempotencyAdapterOptions;
    return { executor: db as TableExecutor, options: { ...rest, ...options } };
  }
  return {
    executor: executorOrOptions as TableExecutorInput,
    options,
  };
}
