import { SYSTEM_TENANT_SCOPE } from "@honocube/contracts";
import { describe, expect, it } from "vitest";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createDrizzleEmailTemplateStore } from "../src/drizzle.js";
import { declareEmailTemplateTable } from "../src/schema/sqlite.js";
import { renderEmailTemplate, DEFAULT_EMAIL_TEMPLATES } from "../src/index.js";
import type { EmailTemplate } from "@honocube/contracts";

describe("Drizzle email templates (issue #355)", () => {
  it("round-trips the full shared shape with locales and renders it after restoration", async () => {
    const client = createClient({ url: ":memory:" });
    const db = drizzle(client);
    await client.execute(readFileSync(join(__dirname, "../schema/sqlite.sql"), "utf8"));
    const store = createDrizzleEmailTemplateStore({ db, table: declareEmailTemplateTable() });
    const template: EmailTemplate = {
      id: "welcome",
      name: "Localized welcome",
      description: "Greeting",
      category: "transactional",
      subject: "Welcome {{name}}",
      bodyHtml: "<p>Hello {{name}}</p>",
      bodyText: "Hello {{name}}",
      locale: "en",
      active: true,
      tenantId: "tenant-a",
      senderName: "Notifications",
      senderEmail: "noreply@example.invalid",
      translations: {
        bn: { subject: "স্বাগতম {{name}}", bodyHtml: "<p>হ্যালো {{name}}</p>" },
      },
      tokens: [{ token: "name", label: "Display name", category: "user" }],
    };
    await store.upsert(template);
    expect((await store.get("welcome", SYSTEM_TENANT_SCOPE))).toMatchObject({ name: template.name, active: true, translations: template.translations, senderName: template.senderName });
    expect(typeof (await store.get("welcome", SYSTEM_TENANT_SCOPE))?.updatedAt).toBe("number");
    const restored = createDrizzleEmailTemplateStore({ db, table: declareEmailTemplateTable() });
    const [retrieved] = await restored.list(SYSTEM_TENANT_SCOPE, { locale: "en", category: "transactional" });
    expect(renderEmailTemplate(retrieved!, { name: "আদা" }, { locale: "bn" }).subject).toContain("আদা");
    await restored.upsert({ ...template, bodyText: "Changed" });
    expect((await restored.get("welcome", SYSTEM_TENANT_SCOPE))?.bodyText).toBe("Changed");
    expect(await restored.delete("welcome", SYSTEM_TENANT_SCOPE)).toBe(true);
    expect(DEFAULT_EMAIL_TEMPLATES.length).toBeGreaterThan(0);
  });
});
