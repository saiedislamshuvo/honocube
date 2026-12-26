/**
 * Schema gists derived from the shipped table factories (table-ports
 * Phase 0).
 *
 * The documented path for every table-owning feature is copy-paste:
 * the developer adds the gist (Drizzle table definition + matching
 * SQL) to their own schema/migrations and Honocube never runs DDL.
 * Gists are *derived from the factories* — the same table objects the
 * reference adapters accept — so gist and factory cannot disagree the
 * way hand-written `.sql` files did (sqlite-derived pg/mysql SQL
 * shipped invalid before this existed).
 *
 * Derivation fails loudly on a column type/default it cannot render
 * faithfully: a gist that silently drops a constraint is worse than
 * no gist. Tests execute the generated SQL per dialect (sqlite/D1
 * and PostgreSQL live, MySQL SQL-generation labelled simulated) and
 * check the docs partial matches this output byte for byte;
 * regenerate it with `scripts/generate-table-gists.mjs` after a build.
 */
import { getTableColumns, getTableName } from "drizzle-orm";
import { getTableConfig as getPgTableConfig } from "drizzle-orm/pg-core";
import { getTableConfig as getMysqlTableConfig } from "drizzle-orm/mysql-core";
import { getTableConfig as getSqliteTableConfig } from "drizzle-orm/sqlite-core";
import { assertSqlIdentifier, type TableDialect } from "@honocube/contracts";
import {
  declareSqliteWriteGuardTable,
  declareSqliteNamingCounterTable,
  declareSqliteIdempotencyTable,
} from "./sqlite.js";
import {
  declarePostgresWriteGuardTable,
  declarePostgresNamingCounterTable,
  declarePostgresIdempotencyTable,
} from "./postgres.js";
import {
  declareMysqlWriteGuardTable,
  declareMysqlNamingCounterTable,
  declareMysqlIdempotencyTable,
} from "./mysql.js";

export interface TableGist {
  /** Feature owning the table, e.g. "idempotency". */
  feature: string;
  dialect: TableDialect;
  tableName: string;
  /** Factory that declares the same table, e.g. "declareSqliteIdempotencyTable". */
  factory: string;
  /** CREATE TABLE (+ CREATE INDEX) SQL for the developer's migration. */
  sql: string;
  /** Copy-paste Drizzle table definition for the developer's schema. */
  typescript: string;
}

interface ColumnInfo {
  property: string;
  name: string;
  columnType: string;
  textType?: string;
  length?: number;
  precision?: number;
  scale?: number;
  withTimezone?: boolean;
  fsp?: number;
  notNull: boolean;
  primary: boolean;
  default: unknown;
  hasDefault: boolean;
}

const QUOTE: Record<TableDialect, string> = {
  postgresql: '"',
  sqlite: '"',
  mysql: "`",
};

function quote(dialect: TableDialect, identifier: string): string {
  assertSqlIdentifier(identifier, "column");
  const q = QUOTE[dialect];
  return `${q}${identifier}${q}`;
}

function sqlType(dialect: TableDialect, column: ColumnInfo): string {
  const fail = (): never => {
    throw new Error(
      `Cannot derive a ${dialect} gist for column "${column.name}": ` +
        `unsupported column type "${column.columnType}". Extend the gist ` +
        `derivation deliberately instead of shipping an approximate gist.`
    );
  };
  switch (dialect) {
    case "postgresql":
      switch (column.columnType) {
        case "PgText": return "text";
        case "PgVarchar": return `varchar(${column.length ?? 255})`;
        case "PgInteger": return "integer";
        case "PgBigInt53":
        case "PgBigInt64": return "bigint";
        case "PgBoolean": return "boolean";
        case "PgTimestamp":
        case "PgTimestampString":
          return column.withTimezone ? "timestamptz" : "timestamp";
        case "PgNumeric":
          return column.precision !== undefined
            ? `numeric(${column.precision}, ${column.scale ?? 0})`
            : "numeric";
        case "PgJsonb": return "jsonb";
        case "PgJson": return "json";
        default: return fail();
      }
    case "mysql":
      switch (column.columnType) {
        case "MySqlVarChar": return `varchar(${column.length ?? 255})`;
        case "MySqlText": return column.textType ?? "text";
        case "MySqlInt": return "int";
        case "MySqlBigInt53":
        case "MySqlBigInt64": return "bigint";
        case "MySqlBoolean": return "boolean";
        case "MySqlTimestamp":
        case "MySqlTimestampString":
          return column.fsp === undefined ? "timestamp" : `timestamp(${column.fsp})`;
        case "MySqlDateTime":
        case "MySqlDateTimeString":
          return column.fsp === undefined ? "datetime" : `datetime(${column.fsp})`;
        case "MySqlDecimal":
          return column.precision !== undefined
            ? `decimal(${column.precision}, ${column.scale ?? 0})`
            : "decimal";
        case "MySqlJson": return "json";
        default: return fail();
      }
    case "sqlite":
      switch (column.columnType) {
        case "SQLiteText": return "text";
        case "SQLiteTextJson": return "text";
        case "SQLiteInteger": return "integer";
        case "SQLiteBoolean": return "integer";
        case "SQLiteTimestamp": return "integer";
        case "SQLiteReal": return "real";
        case "SQLiteBlob": return "blob";
        default: return fail();
      }
  }
}

function tsBuilder(dialect: TableDialect, column: ColumnInfo): string {
  const name = JSON.stringify(column.name);
  const fail = (): never => {
    throw new Error(
      `Cannot derive a ${dialect} TypeScript gist for column "${column.name}": ` +
        `unsupported column type "${column.columnType}".`
    );
  };
  switch (dialect) {
    case "postgresql":
      switch (column.columnType) {
        case "PgText": return `text(${name})`;
        case "PgVarchar": return `varchar(${name}, { length: ${column.length ?? 255} })`;
        case "PgInteger": return `integer(${name})`;
        case "PgBigInt53": return `bigint(${name}, { mode: "number" })`;
        case "PgBigInt64": return `bigint(${name}, { mode: "bigint" })`;
        case "PgBoolean": return `boolean(${name})`;
        case "PgTimestamp":
          return column.withTimezone
            ? `timestamp(${name}, { withTimezone: true })`
            : `timestamp(${name})`;
        case "PgTimestampString":
          return column.withTimezone
            ? `timestamp(${name}, { withTimezone: true, mode: "string" })`
            : `timestamp(${name}, { mode: "string" })`;
        case "PgNumeric":
          return column.precision !== undefined
            ? `numeric(${name}, { precision: ${column.precision}, scale: ${column.scale ?? 0} })`
            : `numeric(${name})`;
        case "PgJsonb": return `jsonb(${name})`;
        case "PgJson": return `json(${name})`;
        default: return fail();
      }
    case "mysql":
      switch (column.columnType) {
        case "MySqlVarChar": return `varchar(${name}, { length: ${column.length ?? 255} })`;
        case "MySqlText": return `${column.textType ?? "text"}(${name})`;
        case "MySqlInt": return `int(${name})`;
        case "MySqlBigInt53": return `bigint(${name}, { mode: "number" })`;
        case "MySqlBigInt64": return `bigint(${name}, { mode: "bigint" })`;
        case "MySqlBoolean": return `boolean(${name})`;
        case "MySqlTimestamp":
          return column.fsp === undefined
            ? `timestamp(${name})`
            : `timestamp(${name}, { fsp: ${column.fsp} })`;
        case "MySqlTimestampString":
          return column.fsp === undefined
            ? `timestamp(${name}, { mode: "string" })`
            : `timestamp(${name}, { mode: "string", fsp: ${column.fsp} })`;
        case "MySqlDateTime":
          return column.fsp === undefined
            ? `datetime(${name})`
            : `datetime(${name}, { fsp: ${column.fsp} })`;
        case "MySqlDateTimeString":
          return column.fsp === undefined
            ? `datetime(${name}, { mode: "string" })`
            : `datetime(${name}, { mode: "string", fsp: ${column.fsp} })`;
        case "MySqlDecimal":
          return column.precision !== undefined
            ? `decimal(${name}, { precision: ${column.precision}, scale: ${column.scale ?? 0} })`
            : `decimal(${name})`;
        case "MySqlJson": return `json(${name})`;
        default: return fail();
      }
    case "sqlite":
      switch (column.columnType) {
        case "SQLiteText": return `text(${name})`;
        case "SQLiteTextJson": return `text(${name}, { mode: "json" })`;
        case "SQLiteInteger": return `integer(${name})`;
        case "SQLiteBoolean": return `integer(${name}, { mode: "boolean" })`;
        case "SQLiteTimestamp": return `integer(${name}, { mode: "timestamp" })`;
        case "SQLiteReal": return `real(${name})`;
        case "SQLiteBlob": return `blob(${name})`;
        default: return fail();
      }
  }
}

function defaultLiteral(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  if (typeof value === "boolean") return value ? "true" : "false";
  throw new Error(
    `Cannot derive a gist default from ${typeof value} value; ` +
      `only number/string/boolean literal defaults are supported.`
  );
}

function tsDefaultLiteral(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  throw new Error(
    `Cannot derive a TypeScript gist default from ${typeof value} value.`
  );
}

/**
 * Renders a check constraint's SQL template chunks back to text,
 * quoting column references. Anything beyond string chunks and column
 * references fails loudly rather than rendering approximately.
 */
function renderCheckSql(
  dialect: TableDialect,
  checkValue: any,
  mode: "sql" | "ts",
  propertyByName: Map<string, string>
): string {
  const chunks = checkValue?.queryChunks;
  if (!Array.isArray(chunks)) {
    throw new Error("Cannot derive a gist check constraint: unexpected shape.");
  }
  let out = "";
  for (const chunk of chunks) {
    if (Array.isArray(chunk?.value)) {
      out += chunk.value.join("");
    } else if (typeof chunk?.name === "string") {
      out +=
        mode === "sql"
          ? quote(dialect, chunk.name)
          : `\${t.${propertyByName.get(chunk.name) ?? chunk.name}}`;
    } else {
      throw new Error(
        "Cannot derive a gist check constraint: unsupported SQL chunk. " +
          "Keep factory checks to column references and literal SQL."
      );
    }
  }
  return out.trim();
}

const TABLE_FN: Record<TableDialect, { fn: string; module: string }> = {
  postgresql: { fn: "pgTable", module: "drizzle-orm/pg-core" },
  mysql: { fn: "mysqlTable", module: "drizzle-orm/mysql-core" },
  sqlite: { fn: "sqliteTable", module: "drizzle-orm/sqlite-core" },
};

function tableConfig(dialect: TableDialect, table: any): any {
  switch (dialect) {
    case "postgresql": return getPgTableConfig(table);
    case "mysql": return getMysqlTableConfig(table);
    case "sqlite": return getSqliteTableConfig(table);
  }
}

/**
 * Derives the SQL + TypeScript gist for one factory-declared table.
 * Exported so plugin packages (later phases) derive their gists the
 * same way instead of hand-writing SQL per dialect.
 */
export function deriveTableGist(
  feature: string,
  dialect: TableDialect,
  factory: string,
  table: any
): TableGist {
  const tableName = assertSqlIdentifier(getTableName(table));
  const config = tableConfig(dialect, table);
  const propertyByColumn = new Map<any, string>();
  for (const [property, column] of Object.entries(getTableColumns(table))) {
    propertyByColumn.set(column, property);
  }
  const columns: ColumnInfo[] = config.columns.map((column: any) => ({
    property: propertyByColumn.get(column) ?? column.name,
    name: column.name,
    columnType: column.columnType,
    textType: column.textType,
    length: column.length,
    precision: column.precision,
    scale: column.scale,
    withTimezone: column.withTimezone,
    fsp: column.fsp,
    notNull: Boolean(column.notNull),
    primary: Boolean(column.primary),
    default: column.default,
    hasDefault: Boolean(column.hasDefault),
  }));
  const propertyByName = new Map(columns.map((c) => [c.name, c.property]));
  const compositePks: string[][] = (config.primaryKeys ?? []).map((pk: any) =>
    pk.columns.map((c: any) => c.name)
  );
  const singlePk =
    compositePks.length === 0
      ? columns.filter((c) => c.primary).map((c) => c.name)
      : [];
  const checks: Array<{ name: string; value: any }> = config.checks ?? [];
  const indexes: Array<{
    name: string;
    columns: string[];
    unique: boolean;
    where?: any;
  }> = (config.indexes ?? []).map((index: any) => {
    const columns = index.config.columns.map((c: any) => {
      if (typeof c?.name !== "string") {
        throw new Error(
          `Cannot derive a gist for index "${index.config.name}": ` +
            `expression indexes are not supported. Keep factory indexes ` +
            `to plain columns so the gist stays faithful.`
        );
      }
      return c.name;
    });
    return {
      name: index.config.name,
      columns,
      unique: Boolean(index.config.unique),
      // Partial index predicate (pg/sqlite); MySQL has none, so a
      // mysql factory must not declare one — renderCheckSql fails
      // loudly on shapes it cannot render faithfully either way.
      where: index.config.where,
    };
  });
  const uniqueConstraints: Array<{ name: string; columns: string[] }> = (
    config.uniqueConstraints ?? []
  ).map((constraint: any) => ({
    name: constraint.name,
    columns: constraint.columns.map((c: any) => c.name),
  }));

  // --- SQL ---
  const lines = columns.map((column) => {
    let line = `  ${quote(dialect, column.name)} ${sqlType(dialect, column)}`;
    if (singlePk.length === 1 && singlePk[0] === column.name) {
      line += " PRIMARY KEY";
    } else if (column.notNull) {
      line += " NOT NULL";
    } else {
      // Explicit NULL: MySQL otherwise gives the first TIMESTAMP
      // column implicit DEFAULT CURRENT_TIMESTAMP semantics the
      // factory never declared.
      line += " NULL";
    }
    if (column.hasDefault) line += ` DEFAULT ${defaultLiteral(column.default)}`;
    return line;
  });
  for (const pk of compositePks) {
    lines.push(
      `  PRIMARY KEY (${pk.map((name) => quote(dialect, name)).join(", ")})`
    );
  }
  for (const check of checks) {
    lines.push(
      `  CONSTRAINT ${quote(dialect, check.name)} CHECK (${renderCheckSql(dialect, check.value, "sql", propertyByName)})`
    );
  }
  for (const constraint of uniqueConstraints) {
    lines.push(
      `  CONSTRAINT ${quote(dialect, constraint.name)} UNIQUE (${constraint.columns.map((name) => quote(dialect, name)).join(", ")})`
    );
  }
  let sqlText =
    `CREATE TABLE ${quote(dialect, tableName)} (\n${lines.join(",\n")}\n);`;
  for (const index of indexes) {
    sqlText +=
      `\nCREATE ${index.unique ? "UNIQUE " : ""}INDEX ${quote(dialect, index.name)} ON ${quote(dialect, tableName)} ` +
      `(${index.columns.map((name) => quote(dialect, name)).join(", ")})` +
      (index.where
        ? ` WHERE ${renderCheckSql(dialect, index.where, "sql", propertyByName)}`
        : "") +
      ";";
  }

  // --- TypeScript ---
  const { fn, module } = TABLE_FN[dialect];
  const builderNames = new Set<string>([fn]);
  const columnLines = columns.map((column) => {
    const builder = tsBuilder(dialect, column);
    builderNames.add(builder.slice(0, builder.indexOf("(")));
    let expr = builder;
    if (singlePk.length === 1 && singlePk[0] === column.name) {
      expr += ".primaryKey()";
    } else if (column.notNull) {
      expr += ".notNull()";
    }
    if (column.hasDefault) expr += `.default(${tsDefaultLiteral(column.default)})`;
    return `  ${column.property}: ${expr},`;
  });
  const extras: string[] = [];
  for (const pk of compositePks) {
    builderNames.add("primaryKey");
    extras.push(
      `primaryKey({ columns: [${pk.map((name) => `t.${propertyByName.get(name)}`).join(", ")}] })`
    );
  }
  for (const check of checks) {
    builderNames.add("check");
    extras.push(
      `check(${JSON.stringify(check.name)}, sql\`${renderCheckSql(dialect, check.value, "ts", propertyByName)}\`)`
    );
  }
  for (const constraint of uniqueConstraints) {
    builderNames.add("unique");
    extras.push(
      `unique(${JSON.stringify(constraint.name)}).on(${constraint.columns.map((name) => `t.${propertyByName.get(name)}`).join(", ")})`
    );
  }
  for (const index of indexes) {
    const builder = index.unique ? "uniqueIndex" : "index";
    builderNames.add(builder);
    extras.push(
      `${builder}(${JSON.stringify(index.name)}).on(${index.columns.map((name) => `t.${propertyByName.get(name)}`).join(", ")})` +
        (index.where
          ? `.where(sql\`${renderCheckSql(dialect, index.where, "ts", propertyByName)}\`)`
          : "")
    );
  }
  const imports = [
    `import { ${[...builderNames].sort().join(", ")} } from "${module}";`,
  ];
  if (checks.length > 0 || indexes.some((index) => index.where)) {
    imports.push(`import { sql } from "drizzle-orm";`);
  }
  const varName = tableName.replace(/_([a-z])/g, (_, ch: string) =>
    ch.toUpperCase()
  );
  const extrasText =
    extras.length > 0 ? `, (t) => [\n  ${extras.join(",\n  ")},\n]` : "";
  const typescript =
    `${imports.join("\n")}\n\n` +
    `export const ${varName} = ${fn}(${JSON.stringify(tableName)}, {\n` +
    `${columnLines.join("\n")}\n}${extrasText});`;

  return { feature, dialect, tableName, factory, sql: sqlText, typescript };
}

/** Every kernel table gist, derived from the shipped factories. */
export function kernelTableGists(): TableGist[] {
  return [
    deriveTableGist("idempotency", "sqlite", "declareSqliteIdempotencyTable", declareSqliteIdempotencyTable()),
    deriveTableGist("idempotency", "postgresql", "declarePostgresIdempotencyTable", declarePostgresIdempotencyTable()),
    deriveTableGist("idempotency", "mysql", "declareMysqlIdempotencyTable", declareMysqlIdempotencyTable()),
    deriveTableGist("naming-counter", "sqlite", "declareSqliteNamingCounterTable", declareSqliteNamingCounterTable()),
    deriveTableGist("naming-counter", "postgresql", "declarePostgresNamingCounterTable", declarePostgresNamingCounterTable()),
    deriveTableGist("naming-counter", "mysql", "declareMysqlNamingCounterTable", declareMysqlNamingCounterTable()),
    deriveTableGist("write-guard", "sqlite", "declareSqliteWriteGuardTable", declareSqliteWriteGuardTable()),
    deriveTableGist("write-guard", "postgresql", "declarePostgresWriteGuardTable", declarePostgresWriteGuardTable()),
    deriveTableGist("write-guard", "mysql", "declareMysqlWriteGuardTable", declareMysqlWriteGuardTable()),
  ];
}

const DIALECT_LABEL: Record<TableDialect, string> = {
  sqlite: "SQLite / Cloudflare D1",
  postgresql: "PostgreSQL",
  mysql: "MySQL",
};

/**
 * Renders gists as the docs cookbook partial. The checked-in partial
 * must match this output byte for byte (enforced by test); regenerate
 * with `packages/api/scripts/generate-table-gists.mjs` after a build.
 */
export function renderTableGistsMarkdown(gists: TableGist[]): string {
  const parts: string[] = [
    "{/* Generated from the schema factories — do not edit by hand. Regenerate with the owning package's scripts/generate-table-gists.mjs. */}",
    "",
  ];
  let currentTable = "";
  for (const gist of gists) {
    if (gist.tableName !== currentTable) {
      currentTable = gist.tableName;
      parts.push(`### ${gist.tableName}`, "");
    }
    parts.push(
      `#### ${DIALECT_LABEL[gist.dialect]} — \`${gist.factory}\``,
      "",
      "```ts",
      gist.typescript,
      "```",
      "",
      "```sql",
      gist.sql,
      "```",
      ""
    );
  }
  return parts.join("\n");
}
