/**
 * Import template generation — moved from the kernel factory (RFC 0003
 * Phase 3.7). Pure result objects; the kernel route formats the response.
 */

export interface ImportTemplateRequest {
  c: any;
  config: any;
  format?: string;
  withSample?: boolean;
  getAdapter: (c: any) => any;
  getContext: (c: any) => Promise<any> | any;
  checkRateLimit: (c: any, appContext: any) => Promise<void> | void;
  checkAccess: (appContext: any, action: string) => Promise<void> | void;
  getTimestampFields: () => any;
  versionControl: any;
  methods: Set<string> | { has: (m: string) => boolean };
  ApiError: any;
}

export type ImportTemplateResult =
  | { kind: "json"; fields: string[]; sample?: Record<string, any> }
  | { kind: "csv"; csv: string; filename: string };

export async function buildImportTemplate(
  req: ImportTemplateRequest
): Promise<ImportTemplateResult> {
  const { c, config, getAdapter, getContext, checkRateLimit, checkAccess, getTimestampFields, versionControl, methods } = req;
  const adapter = getAdapter(c);
  const appContext = (await getContext(c)) as any;
  await checkRateLimit(c, appContext);

        const hasTemplateConfig = (config.roles && typeof config.roles === "object" && (config.roles as any)["import-template"]) ||
          config.permissions?.["import-template"];
        if (hasTemplateConfig) {
          await checkAccess(appContext, "import-template");
        } else if (methods.has("import-preview")) {
          await checkAccess(appContext, "import-preview");
        } else if (methods.has("import-execute")) {
          await checkAccess(appContext, "import-execute");
        }

        const format = req.format || "csv";
        const withSample = req.withSample !== false;

        let templateFields: string[] = [];
        if (config.import?.fields && config.import.fields.length > 0) {
          templateFields = [...config.import.fields];
        } else {
          const tableCols = adapter.getColumns(config.table as any) as Record<string, any>;
          const ts = getTimestampFields();
          const fkMap = new Map<string, string>();

          if (config.relations?.one) {
            for (const rel of config.relations.one) {
              fkMap.set(rel.foreignKey, rel.name);
            }
          }
          if (config.import?.foreignKeys) {
            for (const [srcKey, def] of Object.entries((config.import.foreignKeys as Record<string, any>) || {})) {
              if (def.targetField) fkMap.set(def.targetField, srcKey);
            }
          }

          const colKeys = Object.keys(tableCols);
          for (const key of colKeys) {
            if (key === "id") continue;
            if (config.softDelete && key === config.softDelete) continue;
            if (ts?.created && key === ts.created) continue;
            if (ts?.updated && key === ts.updated) continue;
            if (versionControl && key === versionControl.field) continue;
            if (config.namingSeries && !config.namingSeries.allowManual && key === config.namingSeries.field) continue;
            if (config.hidden && (config.hidden as string[]).includes(key)) continue;

            if (fkMap.has(key)) {
              templateFields.push(fkMap.get(key)!);
            } else {
              templateFields.push(key);
            }
          }
        }

        const sampleRow: Record<string, any> = {};
        for (const field of templateFields) {
          if (config.import?.templateSample && config.import.templateSample[field] !== undefined) {
            sampleRow[field] = config.import.templateSample[field];
          } else {
            const lower = field.toLowerCase();
            if (lower.includes("email")) {
              sampleRow[field] = "user@example.com";
            } else if (lower.includes("phone")) {
              sampleRow[field] = "+1-555-0199";
            } else if (lower.includes("price") || lower.includes("amount") || lower.includes("cost")) {
              sampleRow[field] = 99.99;
            } else if (lower.includes("qty") || lower.includes("quantity") || lower.includes("count")) {
              sampleRow[field] = 10;
            } else if (lower.includes("date")) {
              sampleRow[field] = "2026-01-01";
            } else if (lower.includes("status")) {
              sampleRow[field] = "active";
            } else if (lower.includes("is_") || lower.startsWith("is") || lower.startsWith("has")) {
              sampleRow[field] = true;
            } else {
              sampleRow[field] = `Sample ${field}`;
            }
          }
        }

        if (format === "json") {
          return { kind: "json" as const, fields: templateFields, sample: withSample ? sampleRow : undefined };
        }

        const escapeCell = (val: any): string => {
          if (val === null || val === undefined) return "";
          const str = String(val);
          if (str.includes(",") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
            return `"${str.replace(/"/g, '""')}"`;
          }
          return str;
        };

        const headerLine = templateFields.map(escapeCell).join(",");
        const lines = [headerLine];
        if (withSample) {
          const sampleLine = templateFields.map((f) => escapeCell(sampleRow[f] ?? "")).join(",");
          lines.push(sampleLine);
        }
        const csvContent = lines.join("\r\n") + "\r\n";

        return { kind: "csv" as const, csv: csvContent, filename: `${config.name}-template.csv` };
}
