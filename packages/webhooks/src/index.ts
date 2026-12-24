/**
 * @honocube/webhooks — outbox, delivery pipeline, and endpoint registry.
 *
 * Port-first: persistence behind OutboxStore / DeliveryStore /
 * WebhookEndpointStore; the kernel imposes no schema. (RFC 0002 §3.1/§3.4,
 * RFC 0003 Phase 3.2.)
 */

export { createWebhookPlugin, generateWebhookSecret } from "./plugin.js";
export type { WebhookPluginOptions } from "./plugin.js";
export {
  createMemoryOutboxStore,
  createMemoryDeliveryStore,
  createMemoryWebhookEndpointStore,
} from "./store.js";
export type { OutboxStore, DeliveryStore, WebhookEndpointStore } from "./store.js";
export {
  toWebhookEndpointConfig,
  seedWebhookEndpoints,
  calculateRetryBackoff,
  dispatchSingleWebhook,
  processOutboxQueue,
} from "./pipeline.js";
export type { DispatchWebhookOptions, ProcessOutboxOptions, ProcessOutboxResult } from "./pipeline.js";
export { createWebhookManager } from "./manager.js";
export {
  WEBHOOK_DELIVERY_JOB_NAME,
  createWebhookDeliveryJob,
  webhookDeliveryJobDefinition,
  webhookDeliveryRetryPolicy,
  enqueueWebhookDelivery,
  deliverWebhookRecord,
  isRetryableWebhookFailure,
  recoverStuckWebhookDeliveries,
} from "./jobs.js";
export type {
  WebhookDeliveryJobPayload,
  WebhookDeliveryJobOptions,
  WebhookDeliveryFailure,
  WebhookDeliveryResult,
  RecoverStuckWebhookDeliveriesOptions,
} from "./jobs.js";

// Contract types re-exported for convenience (one definition: contracts).
export type {
  OutboundUrlOptions,
  WebhookEndpoint,
  WebhookEndpointConfig,
  WebhookDeliveryRecord,
  WebhookDeliveryFilter,
  WebhookManager,
  WebhookManagerOptions,
  OutboxRecord,
  OutboxEvent,
  OutboxStatus,
  VerifyWebhookSignatureOptions,
  VerifyWebhookSignatureResult,
  Plugin,
  PluginContext,
  Jobs,
} from "@honocube/contracts";
