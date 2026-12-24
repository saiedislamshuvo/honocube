/**
 * Search-structure gists (table-ports Phase 1): copy-paste DDL for the
 * backing structure each full-text strategy assumes, generated from
 * the same table/field names the resource config declares so gist and
 * config cannot drift. Honocube never runs this DDL — the developer
 * adds it to their migration.
 *
 * - SQLite/D1 `fts5`: standalone FTS5 virtual table kept in sync by
 *   `sync: "hooks"` (or your own triggers with `sync: "triggers"`).
 *   FTS5 joins on the integer `rowid`, so the resource table needs an
 *   integer primary key; UUID/text-PK resources cannot use the ranked
 *   FTS5 path — use `strategy: "like"` or add an integer surrogate.
 * - PostgreSQL `tsvector`: generated `search_vector` column + GIN
 *   index; declare `tsvector: { column: "searchVector" }` (the JS
 *   property name) in the resource search config.
 * - MySQL `fulltext`: FULLTEXT index over exactly `search.fields`
 *   (the MATCH column list must match the index); declare
 *   `fulltext: { index: "<index name>" }`.
 */
import { assertSearchIdentifier } from "./engine.js";

export interface SearchGist {
  dialect: "sqlite" | "postgresql" | "mysql";
  strategy: "fts5" | "tsvector" | "fulltext";
  /** DDL for the developer's migration. */
  sql: string;
  /** Resource `search` config snippet matching the DDL. */
  config: string;
}

function validateFields(fields: string[]): string[] {
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new Error("Search gist requires at least one field.");
  }
  return fields.map((field) => assertSearchIdentifier(field, "field name"));
}

export function fts5SearchGist(options: {
  table: string;
  fields: string[];
  /** Virtual table name. Default `<table>_fts`. */
  virtualTable?: string;
  tokenizer?: string;
}): SearchGist {
  const table = assertSearchIdentifier(options.table, "table name");
  const fields = validateFields(options.fields);
  const virtualTable = assertSearchIdentifier(
    options.virtualTable ?? `${table}_fts`,
    "virtual table name"
  );
  const tokenizer = options.tokenizer
    ? `, tokenize = '${options.tokenizer.replace(/'/g, "''")}'`
    : "";
  return {
    dialect: "sqlite",
    strategy: "fts5",
    sql:
      `CREATE VIRTUAL TABLE "${virtualTable}" USING fts5(\n` +
      `  ${fields.map((f) => `"${f}"`).join(", ")}${tokenizer}\n);`,
    config:
      `search: {\n` +
      `  fields: [${fields.map((f) => JSON.stringify(f)).join(", ")}],\n` +
      `  strategy: "fts5",\n` +
      `  virtualTable: { tableName: ${JSON.stringify(virtualTable)}, sync: "hooks" },\n` +
      `}`,
  };
}

export function tsvectorSearchGist(options: {
  table: string;
  fields: string[];
  /** SQL column name for the generated vector. Default `search_vector`. */
  column?: string;
  /** JS property name declared in config. Default `searchVector`. */
  property?: string;
  language?: string;
}): SearchGist {
  const table = assertSearchIdentifier(options.table, "table name");
  const fields = validateFields(options.fields);
  const column = assertSearchIdentifier(
    options.column ?? "search_vector",
    "column name"
  );
  const property = assertSearchIdentifier(
    options.property ?? "searchVector",
    "field name"
  );
  const language = (options.language ?? "english").replace(/'/g, "''");
  const expression = fields
    .map((f) => `coalesce("${f}", '')`)
    .join(" || ' ' || ");
  return {
    dialect: "postgresql",
    strategy: "tsvector",
    sql:
      `ALTER TABLE "${table}" ADD COLUMN "${column}" tsvector\n` +
      `  GENERATED ALWAYS AS (to_tsvector('${language}', ${expression})) STORED;\n` +
      `CREATE INDEX "${table}_${column}_idx" ON "${table}" USING GIN ("${column}");`,
    config:
      `search: {\n` +
      `  fields: [${fields.map((f) => JSON.stringify(f)).join(", ")}],\n` +
      `  strategy: "tsvector",\n` +
      `  tsvector: { column: ${JSON.stringify(property)}, language: ${JSON.stringify(options.language ?? "english")} },\n` +
      `}`,
  };
}

export function fulltextSearchGist(options: {
  table: string;
  fields: string[];
  /** FULLTEXT index name. Default `ft_<table>_search`. */
  index?: string;
}): SearchGist {
  const table = assertSearchIdentifier(options.table, "table name");
  const fields = validateFields(options.fields);
  const index = assertSearchIdentifier(
    options.index ?? `ft_${table}_search`,
    "index name"
  );
  return {
    dialect: "mysql",
    strategy: "fulltext",
    sql:
      `ALTER TABLE \`${table}\` ADD FULLTEXT INDEX \`${index}\` ` +
      `(${fields.map((f) => `\`${f}\``).join(", ")});`,
    config:
      `search: {\n` +
      `  fields: [${fields.map((f) => JSON.stringify(f)).join(", ")}],\n` +
      `  strategy: "fulltext",\n` +
      `  fulltext: { index: ${JSON.stringify(index)} },\n` +
      `}`,
  };
}

/** All three dialect gists for one resource table/field set. */
export function searchGists(options: {
  table: string;
  fields: string[];
}): SearchGist[] {
  return [
    fts5SearchGist(options),
    tsvectorSearchGist(options),
    fulltextSearchGist(options),
  ];
}
