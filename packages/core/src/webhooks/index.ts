// Webhook contracts live in @honocube/contracts (RFC 0003 Phase 2.1).
// The runtime factories and HMAC helpers are server runtime — they will be
// removed from core in Phase 2.2 (import them from @honocube/api until then).
export {
  createWebhookManager,
  generateWebhookSecret,
  isWebhookEventMatch,
  signWebhookPayload,
  verifyWebhookSignature,
} from "@honocube/api";
export type {
  WebhookEndpoint,
  WebhookDeliveryRecord,
  WebhookDeliveryFilter,
  WebhookManagerOptions,
  WebhookManager,
} from "@honocube/contracts";
