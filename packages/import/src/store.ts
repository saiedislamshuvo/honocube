/**
 * ImportJobStore — the persistence port for async import jobs (RFC 0001
 * v2.4 chunked jobs). The kernel imposes no schema; `./schema/*` defines
 * the canonical row shape.
 */

export interface ImportJob {
  id: string;
  collection: string;
  status: "pending" | "running" | "completed" | "failed";
  totalRows: number;
  processedRows: number;
  creates: number;
  updates: number;
  errors: number;
  error?: string | null;
  tenantId?: string | number | null;
  createdAt: string;
  updatedAt?: string | null;
}

export interface ImportJobStore {
  create(job: ImportJob): ImportJob | Promise<ImportJob>;
  get(id: string): (ImportJob | undefined) | Promise<ImportJob | undefined>;
  list(filter?: { collection?: string; status?: string }): ImportJob[] | Promise<ImportJob[]>;
  update(id: string, patch: Partial<ImportJob>): (ImportJob | undefined) | Promise<ImportJob | undefined>;
  delete(id: string): boolean | Promise<boolean>;
}

export function createMemoryImportJobStore(): ImportJobStore {
  const jobs = new Map<string, ImportJob>();
  return {
    create(job) {
      const item = { ...job, id: job.id || `imp_${Date.now()}_${Math.random().toString(36).substring(2, 7)}` };
      jobs.set(item.id, item);
      return item;
    },
    get(id) {
      return jobs.get(id);
    },
    list(filter) {
      let items = Array.from(jobs.values());
      if (filter?.collection) items = items.filter((j) => j.collection === filter.collection);
      if (filter?.status) items = items.filter((j) => j.status === filter.status);
      return items;
    },
    update(id, patch) {
      const existing = jobs.get(id);
      if (!existing) return undefined;
      const updated = { ...existing, ...patch, id, updatedAt: new Date().toISOString() };
      jobs.set(id, updated);
      return updated;
    },
    delete(id) {
      return jobs.delete(id);
    },
  };
}
