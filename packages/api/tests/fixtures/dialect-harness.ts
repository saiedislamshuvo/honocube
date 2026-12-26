/**
 * Shared dialect test harness (table-ports Phase 0).
 *
 * One setup shape for every table-adapter suite:
 * - sqlite: live, libSQL in-memory (repo dependency).
 * - postgresql: live, PGlite (real PostgreSQL in WASM) when the
 *   optional `@electric-sql/pglite` package is installed.
 * - d1: live, Miniflare's D1 when the optional `miniflare` package is
 *   installed.
 * - mysql: SIMULATED — no live MySQL in this environment. Statements
 *   are rendered to SQL text + params with Drizzle's MySqlDialect and
 *   answered by a test-supplied handler; suites using it must label
 *   themselves simulated/SQL-generation, never live.
 *
 * Optional drivers are deliberately NOT repo dependencies (same policy
 * as dialect-conformance.test.ts): install them in a scratch
 * environment. `setupDialect` returns null with a reason when an
 * optional driver is missing so suites can skip loudly by name
 * instead of silently passing.
 */
import { createClient } from "@libsql/client";
import { drizzle as drizzleLibsql } from "drizzle-orm/libsql";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import { PgDialect } from "drizzle-orm/pg-core";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";

export type HarnessDialect = "sqlite" | "postgresql" | "mysql" | "d1";

export interface DialectHarness {
  dialect: HarnessDialect;
  /** True only when statements run on a real engine. */
  live: boolean;
  /** Drizzle db for the dialect (simulated executor object for mysql). */
  db: any;
  /** Raw client/binding when there is one (libSQL client, PGlite, D1). */
  client?: any;
  /** Execute raw SQL text (DDL/gists), possibly several statements. */
  execSql(sqlText: string): Promise<void>;
  cleanup(): Promise<void>;
}

export interface SimulatedStatement {
  sql: string;
  params: unknown[];
}

export type SimulatedMysqlHandler = (
  statement: SimulatedStatement
) => unknown | Promise<unknown>;

/**
 * Renders a Drizzle SQL object to text + params for a dialect, for
 * SQL-generation assertions (the MySQL simulated tier).
 */
export function renderSql(
  dialect: "postgresql" | "mysql" | "sqlite",
  query: unknown
): SimulatedStatement {
  const renderer =
    dialect === "mysql"
      ? new MySqlDialect()
      : dialect === "postgresql"
        ? new PgDialect()
        : new SQLiteSyncDialect();
  const built = renderer.sqlToQuery(query as any);
  return { sql: built.sql, params: built.params };
}

/**
 * Simulated MySQL executor: records every statement (rendered SQL +
 * params) and answers through the handler (rows array, or an
 * OkPacket-shaped object with `insertId`/`affectedRows`). The result
 * is wrapped in the [result, fields] tuple Drizzle/mysql2 actually
 * resolves — bare packets hid a live bug where every mutation looked
 * landed. This verifies SQL generation and packet handling only —
 * it is not a MySQL server and must be labelled simulated wherever
 * it is used.
 */
export function createSimulatedMysqlExecutor(handler: SimulatedMysqlHandler) {
  const statements: SimulatedStatement[] = [];
  const run = async (query: unknown) => {
    const statement = renderSql("mysql", query);
    statements.push(statement);
    return [await handler(statement), []];
  };
  return {
    statements,
    execute: run,
    queryRaw: run,
  };
}

async function loadOptional(specifier: string): Promise<any | null> {
  try {
    return await import(/* @vite-ignore */ specifier);
  } catch {
    return null;
  }
}

export async function setupDialect(
  dialect: HarnessDialect,
  options: { mysqlHandler?: SimulatedMysqlHandler } = {}
): Promise<DialectHarness | null> {
  switch (dialect) {
    case "sqlite": {
      const client = createClient({ url: ":memory:" });
      return {
        dialect,
        live: true,
        db: drizzleLibsql(client),
        client,
        execSql: async (sqlText) => {
          await client.executeMultiple(sqlText);
        },
        cleanup: async () => client.close(),
      };
    }
    case "postgresql": {
      const pglite = await loadOptional("@electric-sql/pglite");
      if (!pglite) return null;
      const { drizzle } = await import("drizzle-orm/pglite" as any);
      const client = new pglite.PGlite();
      return {
        dialect,
        live: true,
        db: drizzle(client),
        client,
        execSql: async (sqlText) => {
          await client.exec(sqlText);
        },
        cleanup: async () => {
          await client.close();
        },
      };
    }
    case "d1": {
      const miniflare = await loadOptional("miniflare");
      if (!miniflare) return null;
      // Miniflare v5 changed the constructor shape; it ships a
      // converter for the v4 options used here.
      const v4Options = {
        modules: true,
        script: "export default { fetch() { return new Response('ok') } }",
        d1Databases: ["DB"],
      };
      const mf = new miniflare.Miniflare(
        typeof miniflare.convertV4MiniflareOptions === "function"
          ? miniflare.convertV4MiniflareOptions(v4Options)
          : v4Options
      );
      const binding = await mf.getD1Database("DB");
      const { drizzle } = await import("drizzle-orm/d1");
      return {
        dialect,
        live: true,
        db: drizzle(binding),
        client: binding,
        execSql: async (sqlText) => {
          await binding.exec(sqlText.replace(/\n/g, " "));
        },
        cleanup: async () => {
          await mf.dispose();
        },
      };
    }
    case "mysql": {
      const executor = createSimulatedMysqlExecutor(
        options.mysqlHandler ?? (() => [])
      );
      return {
        dialect,
        live: false,
        db: executor,
        client: executor,
        execSql: async () => {
          throw new Error(
            "MySQL harness is simulated/SQL-generation only; gist SQL " +
              "cannot be executed here. Assert on the rendered SQL instead."
          );
        },
        cleanup: async () => {},
      };
    }
  }
}

/** Human label for suite names, honest about the simulated tier. */
export function dialectLabel(dialect: HarnessDialect): string {
  switch (dialect) {
    case "sqlite": return "sqlite (live)";
    case "postgresql": return "postgresql via pglite (live)";
    case "d1": return "d1 via miniflare (live)";
    case "mysql": return "mysql (SIMULATED, SQL-generation only)";
  }
}
