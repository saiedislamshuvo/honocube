import { describe, it, expect } from "vitest";
import { z } from "zod";
import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { createApp, createDrizzleAdapter } from "@honocube/api";
import {
  createImportPlugin,
  defineImport,
  transformSheetRows,
  importTemplate,
  importErrorsCsv,
  buildWorkbook,
  parseWorkbook,
} from "../src/index.js";

const workOrders = sqliteTable("work_orders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  number: text("number").notNull(),
  customerName: text("customer_name"),
  status: text("status"),
  createdBy: text("created_by"),
});
const workOrderItems = sqliteTable("work_order_items", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workOrderNumber: text("work_order_number").notNull(),
  lineNo: integer("line_no").notNull(),
  productSku: text("product_sku"),
  qty: integer("qty"),
});
const products = sqliteTable("products", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  sku: text("sku").notNull(),
  name: text("name"),
});
const itemPrices = sqliteTable("item_prices", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workOrderNumber: text("work_order_number").notNull(),
  currencyCode: text("currency_code").notNull(),
  amount: real("amount"),
});
const itemTags = sqliteTable("item_tags", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  workOrderNumber: text("work_order_number").notNull(),
  tag: text("tag").notNull(),
});

const workOrderImport = defineImport({
  name: "work-orders",
  sheets: [
    {
      sheet: "Work Orders", resource: "workOrders", lookupBy: "number",
      columns: {
        "WO No": { field: "number", required: true, sample: "WO-1" },
        Customer: "customerName",
        Status: "status",
        "Created By": "createdBy",
      },
      updateWhen: { status: "draft" },
      protect: ["createdBy"],
    },
    {
      sheet: "Items", resource: "workOrderItems",
      lookupBy: ["workOrderNumber", "lineNo"],
      columns: {
        "WO No": "workOrderNumber",
        Line: "lineNo",
        Product: "productSku",
        Qty: "qty",
        Tags: {
          field: "tags", split: ",", to: "itemTags", valueField: "tag",
          linkField: "workOrderNumber", linkFrom: "workOrderNumber",
        },
      },
      foreign: { productSku: { resource: "products", by: "sku", create: true } },
      dynamic: [{
        pattern: "price_{currency}", to: "itemPrices",
        keyField: "currencyCode", valueField: "amount",
        linkField: "workOrderNumber", linkFrom: "workOrderNumber",
        keys: ["BDT", "USD"],
      }],
    },
  ],
});

async function setup(extra: any = {}) {
  const client = createClient({ url: ":memory:" });
  const db = drizzle(client);
  for (const sql of [
    `CREATE TABLE work_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL, customer_name TEXT, status TEXT, created_by TEXT)`,
    `CREATE TABLE work_order_items (id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_number TEXT NOT NULL, line_no INTEGER NOT NULL, product_sku TEXT, qty INTEGER)`,
    `CREATE TABLE products (id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL, name TEXT)`,
    `CREATE TABLE item_prices (id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_number TEXT NOT NULL, currency_code TEXT NOT NULL, amount REAL)`,
    `CREATE TABLE item_tags (id INTEGER PRIMARY KEY AUTOINCREMENT, work_order_number TEXT NOT NULL, tag TEXT NOT NULL)`,
  ]) await client.execute(sql);
  const adapter = createDrizzleAdapter(db, { dialect: "sqlite" });
  const app = createApp({
    adapter,
    plugins: [createImportPlugin({ imports: [workOrderImport], public: true, ...extra })],
  } as any);
  const wo = app.defineResource({ public: true, name: "workOrders", table: workOrders,
    methods: ["list", "create", "import"],
    validator: z.object({ number: z.string(), customerName: z.string().optional(),
      status: z.string().optional(), createdBy: z.string().optional() }) });
  const items = app.defineResource({ public: true, name: "workOrderItems", table: workOrderItems,
    methods: ["list", "create", "import"],
    validator: z.object({ workOrderNumber: z.string(), lineNo: z.number(),
      productSku: z.string().optional(), qty: z.number().optional() }) });
  const prods = app.defineResource({ public: true, name: "products", table: products,
    methods: ["list", "create", "import"],
    validator: z.object({ sku: z.string(), name: z.string().optional() }) });
  const prices = app.defineResource({ public: true, name: "itemPrices", table: itemPrices,
    methods: ["list", "create", "import"],
    validator: z.object({ workOrderNumber: z.string(), currencyCode: z.string(), amount: z.number().optional() }) });
  const tags = app.defineResource({ public: true, name: "itemTags", table: itemTags,
    methods: ["list", "create", "import"],
    validator: z.object({ workOrderNumber: z.string(), tag: z.string() }) });
  const api = app.defineApi({ workOrders: wo, workOrderItems: items, products: prods, itemPrices: prices, itemTags: tags });
  return { client, api, wo };
}

const json = (body: any) => ({
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("defineImport workbook", () => {
  it("transforms aliases, dynamic pivot and separated values", () => {
    const t = transformSheetRows(workOrderImport.sheets[1]!, [{
      "WO No": "WO-1", Line: 1, Product: "SKU-1", Qty: 2,
      Tags: "urgent, export", price_BDT: 500, price_USD: 5,
    }]);
    expect(t.rows).toEqual([{ workOrderNumber: "WO-1", lineNo: 1, productSku: "SKU-1", qty: 2 }]);
    const prices = t.children.find((c) => c.resource === "itemPrices")!;
    expect(prices.rows).toEqual([
      { workOrderNumber: "WO-1", currencyCode: "BDT", amount: 500 },
      { workOrderNumber: "WO-1", currencyCode: "USD", amount: 5 },
    ]);
    const tags = t.children.find((c) => c.resource === "itemTags")!;
    expect(tags.rows.map((r) => r.tag)).toEqual(["urgent", "export"]);
    expect(t.foreignCreates).toEqual([{ resource: "products", by: "sku", values: ["SKU-1"] }]);
  });

  it("template uses aliases/order/sample and expands dynamic keys; xlsx round-trips", async () => {
    const template = importTemplate(workOrderImport);
    expect(template[0]!.headers).toEqual(["WO No", "Customer", "Status", "Created By"]);
    expect(template[0]!.required).toEqual(["WO No"]);
    expect(template[1]!.headers).toContain("price_BDT");
    const bytes = buildWorkbook(template.map((t) => ({ name: t.sheet, headers: t.headers, rows: t.sample })));
    const parsed = await parseWorkbook(bytes);
    expect(parsed.map((s) => s.name)).toEqual(["Work Orders", "Items"]);
    expect(parsed[0]!.rows[0]).toMatchObject({ "WO No": "WO-1" });
  });

  it("runs nested workbook: parent, items, prices, tags, foreign product created", async () => {
    const { api, client } = await setup();
    const preview = await api.request("/imports/work-orders/preview", json({ sheets: {
      "Work Orders": [{ "WO No": "WO-1", Customer: "Acme", Status: "draft", "Created By": "saied" }],
      Items: [{ "WO No": "WO-1", Line: 1, Product: "SKU-1", Qty: 2, Tags: "urgent,export", price_BDT: 500 }],
    } }));
    expect(preview.status).toBe(200);
    const previewJson: any = await preview.json();
    expect(previewJson.results.dryRun).toBe(true);
    expect(previewJson.results.created).toBeGreaterThanOrEqual(2);
    expect((await client.execute("SELECT COUNT(*) c FROM work_orders")).rows[0]!.c).toBe(0);

    const run = await api.request("/imports/work-orders/run", json({ sheets: {
      "Work Orders": [{ "WO No": "WO-1", Customer: "Acme", Status: "draft", "Created By": "saied" }],
      Items: [{ "WO No": "WO-1", Line: 1, Product: "SKU-1", Qty: 2, Tags: "urgent,export", price_BDT: 500, price_USD: 5 }],
    } }));
    expect(run.status).toBe(200);
    const runJson: any = await run.json();
    expect(runJson.results.errors).toEqual([]);
    expect((await client.execute("SELECT customer_name FROM work_orders")).rows[0]!.customer_name).toBe("Acme");
    expect((await client.execute("SELECT sku FROM products")).rows.map((r) => r.sku)).toEqual(["SKU-1"]);
    expect((await client.execute("SELECT currency_code, amount FROM item_prices ORDER BY currency_code")).rows)
      .toEqual([{ currency_code: "BDT", amount: 500 }, { currency_code: "USD", amount: 5 }]);
    expect((await client.execute("SELECT tag FROM item_tags ORDER BY tag")).rows.map((r) => r.tag))
      .toEqual(["export", "urgent"]);

    // updateWhen: draft updates, protected createdBy stays; then status
    // moves out of draft and the next import is skipped.
    const upd = await api.request("/imports/work-orders/run", json({ sheets: {
      "Work Orders": [{ "WO No": "WO-1", Customer: "Acme 2", Status: "confirmed", "Created By": "hacker" }],
    } }));
    const updJson: any = await upd.json();
    expect(updJson.results.sheets["Work Orders"].updated).toBe(1);
    const row = (await client.execute("SELECT customer_name, created_by, status FROM work_orders")).rows[0]!;
    expect(row).toMatchObject({ customer_name: "Acme 2", created_by: "saied", status: "confirmed" });

    const skipped = await api.request("/imports/work-orders/run", json({ sheets: {
      "Work Orders": [{ "WO No": "WO-1", Customer: "Acme 3", Status: "confirmed" }],
    } }));
    const skippedJson: any = await skipped.json();
    expect(skippedJson.results.sheets["Work Orders"].skipped).toBe(1);
    expect((await client.execute("SELECT customer_name FROM work_orders")).rows[0]!.customer_name).toBe("Acme 2");
  });

  it("flat resource route resolves sheet from descriptor; template + errors csv routes", async () => {
    const { api, wo } = await setup();
    const flat = await wo.request("/import", json({ rows: [{ number: "WO-9", customerName: "Flat" }] }));
    expect(flat.status).toBe(200);
    const template = await api.request("/imports/work-orders/template?format=xlsx");
    expect(template.status).toBe(200);
    const parsed = await parseWorkbook(new Uint8Array(await template.arrayBuffer()));
    expect(parsed[0]!.headers).toContain("WO No");
    expect(importErrorsCsv([{ sheet: "Items", index: 2, code: "X", message: "bad, row" }]))
      .toContain('Items,3,,X,"bad, row"');
  });

  it("async run enqueues through jobs client", async () => {
    const enqueued: any[] = [];
    const jobs = { enqueue: async (job: any, payload: any) => {
      enqueued.push({ name: job.name, payload }); return { jobId: "job-1" };
    } };
    const { api } = await setup({ jobs });
    const res = await api.request("/imports/work-orders/run", json({
      async: true, sheets: { "Work Orders": [{ "WO No": "WO-2" }] },
    }));
    expect(res.status).toBe(202);
    expect(enqueued[0].name).toBe("import.run");
    expect(enqueued[0].payload.sheets["Work Orders"]).toHaveLength(1);
  });
});
