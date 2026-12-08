import { eq } from "drizzle-orm";
import type { ImportJob, ImportJobStore } from "./store.js";

export function createDrizzleImportJobStore(options: { db: any; table: any }): ImportJobStore {
  const { db, table } = options;
  const toRow = (job: ImportJob) => ({
    id: job.id,
    collection: job.collection,
    status: job.status,
    totalRows: job.totalRows,
    processedRows: job.processedRows,
    creates: job.creates,
    updates: job.updates,
    errors: job.errors,
    error: job.error ?? null,
    tenantId: job.tenantId == null ? null : String(job.tenantId),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt ?? null,
  });
  const fromRow = (r: any): ImportJob => ({
    id: r.id,
    collection: r.collection,
    status: r.status,
    totalRows: Number(r.totalRows),
    processedRows: Number(r.processedRows),
    creates: Number(r.creates),
    updates: Number(r.updates),
    errors: Number(r.errors),
    error: r.error ?? null,
    tenantId: r.tenantId ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt ?? null,
  });
  const store: ImportJobStore = {
    async create(job) {
      const item = { ...job, id: job.id || `imp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}` };
      await db.insert(table).values(toRow(item));
      return item;
    },
    async get(id) {
      const [row] = await db.select().from(table).where(eq(table.id, id)).limit(1);
      return row ? fromRow(row) : undefined;
    },
    async list(filter) {
      let items = (await db.select().from(table)).map(fromRow);
      if (filter?.collection) items = items.filter((j: ImportJob) => j.collection === filter.collection);
      if (filter?.status) items = items.filter((j: ImportJob) => j.status === filter.status);
      return items;
    },
    async update(id, patch) {
      const existing = await store.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...patch, id, updatedAt: new Date().toISOString() };
      await db.update(table).set(toRow(updated)).where(eq(table.id, id));
      return updated;
    },
    async delete(id) {
      if (!(await store.get(id))) return false;
      await db.delete(table).where(eq(table.id, id));
      return true;
    },
  };
  return store;
}
