/**
 * Minimal .xlsx workbook read/write with no dependencies — enough
 * for import templates and user-filled workbooks: named sheets,
 * header row, string/number/boolean cells. Writing uses stored
 * (uncompressed) zip entries; reading inflates via the platform
 * DecompressionStream (browsers, Node 18+).
 */

export interface WorkbookSheet {
  name: string;
  headers: string[];
  rows: Record<string, unknown>[];
}

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unesc = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const colName = (i: number): string => {
  let n = i + 1, out = "";
  while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); }
  return out;
};
const colIndex = (ref: string): number => {
  let n = 0;
  for (const ch of ref) { if (ch < "A" || ch > "Z") break; n = n * 26 + (ch.charCodeAt(0) - 64); }
  return n - 1;
};

// CRC32 for zip entries.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();
const crc32 = (data: Uint8Array): number => {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

function zipStore(files: Array<{ name: string; data: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.data.length, true);
    local.setUint32(22, f.data.length, true);
    local.setUint16(26, name.length, true);
    chunks.push(new Uint8Array(local.buffer), name, f.data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, f.data.length, true);
    cen.setUint32(24, f.data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let pos = 0;
  for (const c of all) { out.set(c, pos); pos += c.length; }
  return out;
}

async function unzip(data: Uint8Array): Promise<Map<string, Uint8Array>> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const files = new Map<string, Uint8Array>();
  let i = 0;
  while (i + 30 <= data.length && view.getUint32(i, true) === 0x04034b50) {
    const method = view.getUint16(i + 8, true);
    const compSize = view.getUint32(i + 18, true);
    const nameLen = view.getUint16(i + 26, true);
    const extraLen = view.getUint16(i + 28, true);
    const name = new TextDecoder().decode(data.subarray(i + 30, i + 30 + nameLen));
    const start = i + 30 + nameLen + extraLen;
    const comp = data.subarray(start, start + compSize);
    if (method === 0) {
      files.set(name, comp.slice());
    } else if (method === 8) {
      const stream = new Blob([comp as BlobPart]).stream()
        .pipeThrough(new DecompressionStream("deflate-raw"));
      files.set(name, new Uint8Array(await new Response(stream).arrayBuffer()));
    } else {
      throw new Error(`Unsupported xlsx compression method ${method}.`);
    }
    i = start + compSize;
  }
  if (files.size === 0) throw new Error("Not a valid .xlsx file.");
  return files;
}

const cellXml = (ref: string, value: unknown): string => {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "number") return `<c r="${ref}"><v>${value}</v></c>`;
  if (typeof value === "boolean") return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t>${esc(String(value))}</t></is></c>`;
};

/** Build a .xlsx template workbook: one sheet per import sheet. */
export function buildWorkbook(sheets: WorkbookSheet[]): Uint8Array {
  const enc = new TextEncoder();
  const sheetFiles = sheets.map((sheet, si) => {
    const rowsXml: string[] = [];
    const allRows = [sheet.headers, ...sheet.rows.map((r) => sheet.headers.map((h) => r[h]))];
    allRows.forEach((cells, ri) => {
      const cellsXml = cells.map((v, ci) => cellXml(`${colName(ci)}${ri + 1}`, v)).join("");
      rowsXml.push(`<row r="${ri + 1}">${cellsXml}</row>`);
    });
    return {
      name: `xl/worksheets/sheet${si + 1}.xml`,
      data: enc.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `<sheetData>${rowsXml.join("")}</sheetData></worksheet>`
      ),
    };
  });
  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
    sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
    `</sheets></workbook>`;
  const relsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    sheets.map((_, i) =>
      `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    ).join("") + `</Relationships>`;
  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    sheets.map((_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    ).join("") + `</Types>`;
  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;
  return zipStore([
    { name: "[Content_Types].xml", data: enc.encode(contentTypes) },
    { name: "_rels/.rels", data: enc.encode(rootRels) },
    { name: "xl/workbook.xml", data: enc.encode(workbookXml) },
    { name: "xl/_rels/workbook.xml.rels", data: enc.encode(relsXml) },
    ...sheetFiles,
  ]);
}

/** Parse a .xlsx workbook into named sheets of header-keyed rows. */
export async function parseWorkbook(data: Uint8Array): Promise<WorkbookSheet[]> {
  const files = await unzip(data);
  const dec = new TextDecoder();
  const shared: string[] = [];
  const sharedXml = files.get("xl/sharedStrings.xml");
  if (sharedXml) {
    for (const m of dec.decode(sharedXml).matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push([...m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unesc(t[1]!)).join(""));
    }
  }
  const workbook = dec.decode(files.get("xl/workbook.xml") ?? new Uint8Array());
  const rels = dec.decode(files.get("xl/_rels/workbook.xml.rels") ?? new Uint8Array());
  const relTarget = new Map<string, string>();
  for (const m of rels.matchAll(/Id="([^"]+)"[^>]*Target="([^"]+)"/g)) relTarget.set(m[1]!, m[2]!);
  const sheets: WorkbookSheet[] = [];
  for (const m of workbook.matchAll(/<sheet[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const name = unesc(m[1]!);
    let target = relTarget.get(m[2]!) ?? "";
    if (!target.startsWith("xl/")) target = "xl/" + target.replace(/^\//, "");
    const xml = dec.decode(files.get(target) ?? new Uint8Array());
    const grid: unknown[][] = [];
    for (const rowMatch of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells: unknown[] = [];
      for (const cellMatch of rowMatch[1]!.matchAll(/<c\s+([^>]*)>([\s\S]*?)<\/c>|<c\s+([^>]*)\/>/g)) {
        const attrs = cellMatch[1] ?? cellMatch[3] ?? "";
        const inner = cellMatch[2] ?? "";
        const ref = /r="([A-Z]+)\d+"/.exec(attrs)?.[1] ?? "A";
        const type = /t="([^"]+)"/.exec(attrs)?.[1];
        let value: unknown;
        if (type === "inlineStr") {
          value = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unesc(t[1]!)).join("");
        } else {
          const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
          if (v === undefined) value = undefined;
          else if (type === "s") value = shared[Number(v)] ?? "";
          else if (type === "b") value = v === "1";
          else if (type === "str") value = unesc(v);
          else value = Number(v);
        }
        cells[colIndex(ref)] = value;
      }
      grid.push(cells);
    }
    const headers = (grid[0] ?? []).map((h) => String(h ?? ""));
    const rows = grid.slice(1)
      .filter((cells) => cells.some((v) => v !== undefined && v !== ""))
      .map((cells) => Object.fromEntries(headers.map((h, i) => [h, cells[i]])));
    sheets.push({ name, headers, rows });
  }
  return sheets;
}
