/**
 * The kernel mount seam (RFC 0002 §3.1 / RFC 0003 Phase 3).
 *
 * Optional packages (audit, webhooks, notifications, …) implement `Feature`
 * and are passed to `createApp({ features: [...] })`. The kernel owns no
 * module state or schema — features bring their own storage through ports.
 */

import type { AuditEntry } from "./audit.js";
import type { OutboxRecord } from "./outbox.js";

export interface FeatureContext {
  /** Hono app the feature mounts its admin routes on. */
  app: any;
  /** The app's realtime event bus, when enabled. */
  eventBus?: any;
  /** The resource apps registered on this api, keyed by name. */
  resources?: Record<string, any>;
  /** Called by transactional feature work to enqueue commit-phase behavior. */
  afterCommit?: (tx: any, handler: () => void | Promise<void>) => void;
}

export interface Feature {
  /** Unique feature id ("audit", "webhooks", …). */
  name: string;
  /** Called once at app assembly — mount routes here (synchronous). */
  register(ctx: FeatureContext): void;
  /**
   * Kernel audit seam: receives the entries the kernel builds on mutations
   * (diffs included). Implementations persist through their own store port.
   */
  auditSink?(entry: AuditEntry): void | Promise<void>;
  /**
   * Kernel outbox seam (RFC 0002 §3.4): receives outbox records inside the
   * mutation transaction. Implementations persist through their own store
   * port and deliver after commit (e.g. via `c.executionCtx.waitUntil`).
   */
  outboxSink?(
    entry: OutboxRecord,
    tx: any,
    c: any,
    appContext: any
  ): void | Promise<void>;
  /** Mutation commit phase: subscribe before the resource transaction runs. */
  afterCommit?(
    entry: OutboxRecord,
    c: any,
    appContext: any
  ): void | Promise<void>;
  /**
   * Kernel write-validation seam: runs on create/update payloads before the
   * write. Returning `{ valid: false }` rejects the request with 422
   * (e.g. @honocube/custom-fields validating runtime field definitions).
   */
  validateWrite?(
    data: any,
    ctx: { resource: string; action: string }
  ):
    | { valid: boolean; errors?: Record<string, string> }
    | Promise<{ valid: boolean; errors?: Record<string, string> }>;
  /**
   * Import-execution seam: the kernel's per-resource import routes delegate
   * row processing here (e.g. @honocube/import's FK-resolution engine).
   */
  importExecutor?(ctx: {
    c: any;
    isPreview: boolean;
    config: any;
    getAdapter: (c: any) => any;
    getContext: (c: any) => Promise<any> | any;
    checkRateLimit: (c: any, appContext: any) => Promise<void> | void;
    checkAccess: (appContext: any, action: string) => Promise<void> | void;
    resolveTenancy: (c: any, appContext: any, adapter: any) => Promise<any> | any;
    runTransaction: (c: any, fn: (tx: any) => Promise<any>) => Promise<any>;
    sanitizeWritePayload: (data: any, appContext: any, existing?: any) => Promise<any> | any;
    syncSearch?: (action: string, record: any, tx: any) => Promise<void> | void;
    ApiError: any;
  }): Promise<any>;
  /** Import-template seam: generates the CSV/JSON template for a resource. */
  importTemplate?(req: {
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
  }): Promise<any> | any;
}
