import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import {
  createDrizzleAdapter,
  createSqliteIdempotencyStorage,
} from "@honocube/api";
import { createDrizzleAuditLogStore } from "@honocube/audit/drizzle";
import { auditLogs } from "./schema.js";

/**
 * Database wiring shared by the server and the migrate script.
 * DATABASE_URL is a libSQL/SQLite URL: `file:./data/app.db` for a
 * local file (single VPS), or a Turso/libSQL server URL when
 * several instances must share one database. For PostgreSQL/MySQL,
 * swap the Drizzle driver + `dialect` — the resource code does not
 * change (see the VPS deploy guide).
 */
export function createDb(databaseUrl: string) {
  const client = createClient({ url: databaseUrl });
  const db = drizzle(client);
  const adapter = createDrizzleAdapter(db, {
    dialect: "sqlite",
    driver: "libsql",
  });
  return {
    client,
    db,
    adapter,
    idempotencyStorage: createSqliteIdempotencyStorage(adapter),
    // Explicit persistent store for the audit plugin — no implicit
    // in-memory default. Pointed at your audit_logs table above.
    auditStore: createDrizzleAuditLogStore({ db, table: auditLogs }),
  };
}
