import { describe, it, expect, vi, afterEach } from "vitest";
import { generate, listPlugins, main, parseArgs, PLUGIN_PACKAGES } from "../src/index.js";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = (...rest: string[]) => ["node", "honocube", ...rest];
const tmpOut = () => mkdtempSync(join(tmpdir(), "honocube-gen-"));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("honocube generate (Issue #268)", () => {
  it("lists plugins and their owning packages", () => {
    const plugins = listPlugins();
    expect(plugins).toContain("audit");
    expect(plugins).toContain("webhooks");
    // currency/domains own tables too (P0.5a) — they were missing here.
    expect(plugins).toContain("currency");
    expect(plugins).toContain("domains");
    expect(PLUGIN_PACKAGES.audit.pkg).toBe("@honocube/audit");
    expect(PLUGIN_PACKAGES.currency.pkg).toBe("@honocube/currency");
    expect(PLUGIN_PACKAGES.domains.pkg).toBe("@honocube/domains");
  });

  it("emits the checked-in schema SQL for a plugin and dialect", () => {
    const out = tmpOut();
    const result = generate("audit", { dialect: "sqlite", out });
    expect(result.files).toHaveLength(1);
    expect(existsSync(result.files[0].to)).toBe(true);
    const sql = readFileSync(result.files[0].to, "utf8");
    expect(sql).toContain("CREATE TABLE");
    expect(result.factoryImport).toContain("declareAuditTable");
  });

  it("emits currency and domains DDL", () => {
    const currency = generate("currency", { dialect: "sqlite", out: tmpOut() });
    expect(currency.files[0].sql).toContain("currencies");
    expect(currency.files[0].sql).toContain("exchange_rates");
    expect(currency.factoryImport).toContain("declareCurrencyTable");

    const domains = generate("domains", { dialect: "sqlite", out: tmpOut() });
    expect(domains.files[0].sql).toContain("tenant_domains");
    expect(domains.factoryImport).toContain("declareTenantDomainTable");
  });

  it("emits the perf-B plugin indexes in generated DDL", () => {
    const webhooks = generate("webhooks", { dialect: "mysql", out: tmpOut() });
    expect(webhooks.files[0].sql).toContain("webhook_outbox_status_retry_idx");
    expect(webhooks.files[0].sql).toContain("webhook_deliveries_tenant_timestamp_idx");
    const notifications = generate("notifications", { dialect: "sqlite", out: tmpOut() });
    expect(notifications.files[0].sql).toContain("notifications_tenant_read_created_idx");
    const audit = generate("audit", { dialect: "postgres", out: tmpOut() });
    expect(audit.files[0].sql).toContain("audit_logs_tenant_record_timestamp_idx");
  });

  it("refuses honestly for unknown plugins and missing dialects", () => {
    expect(() => generate("nope")).toThrow(/Unknown plugin/);
    // import is the one plugin package with no tables of its own.
    expect(() => generate("import")).toThrow(/import owns no tables/);
    // Phase 3 shipped pg/mysql SQL for every plugin, so currency
    // postgres now emits (the CLI copies shipped schema/<dialect>.sql).
    const currencyPg = generate("currency", { dialect: "postgres", out: tmpOut() });
    expect(currencyPg.files[0].sql).toContain("numeric(20, 10)");
    expect(() => generate("currency", { dialect: "oracle" as any, out: tmpOut() })).toThrow(
      /ships no oracle schema\. Available: sqlite, postgres, mysql/
    );
  });
});

describe("CLI argv (P0.5a)", () => {
  it("accepts both `honocube generate <plugin>` and `honocube <plugin>`", () => {
    expect(parseArgs(argv("generate", "audit"))).toMatchObject({ plugin: "audit", dialect: "sqlite" });
    expect(parseArgs(argv("audit"))).toMatchObject({ plugin: "audit", dialect: "sqlite" });
    expect(parseArgs(argv("generate", "--list"))).toMatchObject({ list: true, plugin: "" });
    expect(parseArgs(argv("--list"))).toMatchObject({ list: true, plugin: "" });
  });

  it("parses --dialect/--out in space and = forms", () => {
    expect(parseArgs(argv("generate", "audit", "--dialect", "postgres", "--out", "migrations"))).toMatchObject({
      plugin: "audit",
      dialect: "postgres",
      out: "migrations",
    });
    expect(parseArgs(argv("audit", "--dialect=mysql", "--out=migrations"))).toMatchObject({
      plugin: "audit",
      dialect: "mysql",
      out: "migrations",
    });
  });

  it("--help exits 0 and prints usage (both forms)", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(main(argv("--help"))).toBe(0);
    expect(main(argv("generate", "--help"))).toBe(0);
    expect(main(argv("-h"))).toBe(0);
    expect(log.mock.calls.flat().join("\n")).toContain("honocube generate <plugin>");
  });

  it("--list exits 0 and includes currency/domains", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(main(argv("generate", "--list"))).toBe(0);
    const printed = log.mock.calls.flat().join("\n");
    expect(printed).toContain("currency");
    expect(printed).toContain("@honocube/domains");
  });

  it("runs generate end-to-end in both forms", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const outA = tmpOut();
    expect(main(argv("generate", "currency", "--out", outA))).toBe(0);
    expect(existsSync(join(outA, "sqlite-currency.sql"))).toBe(true);

    const outB = tmpOut();
    expect(main(argv("domains", "--out", outB))).toBe(0);
    expect(existsSync(join(outB, "sqlite-domains.sql"))).toBe(true);
  });

  it("errors exit 1: no plugin, unknown plugin, bad dialect, unknown option", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(main(argv())).toBe(1);
    expect(main(argv("generate"))).toBe(1);
    expect(main(argv("generate", "nope"))).toBe(1);
    expect(main(argv("generate", "audit", "--dialect", "oracle"))).toBe(1);
    expect(main(argv("generate", "audit", "--bogus"))).toBe(1);
    expect(main(argv("generate", "audit", "extra"))).toBe(1);
    const printed = error.mock.calls.flat().join("\n");
    expect(printed).toContain("Unknown plugin 'nope'");
    expect(printed).toContain("Unknown dialect 'oracle'");
    expect(printed).toContain("Unknown option '--bogus'");
  });
});
