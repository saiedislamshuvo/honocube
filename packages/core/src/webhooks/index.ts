// Webhook contracts and stateless signing/matching utilities live in
// @honocube/contracts (RFC 0003 Phase 2.2 — core holds no server runtime;
// import createWebhookManager from @honocube/api).
export {
  generateWebhookSecret,
  isWebhookEventMatch,
  signWebhookPayload,
  verifyWebhookSignature,
} from "@honocube/contracts";
export type {
  WebhookEndpoint,
  WebhookDeliveryRecord,
  WebhookDeliveryFilter,
  WebhookManagerOptions,
  WebhookManager,
  VerifyWebhookSignatureOptions,
  VerifyWebhookSignatureResult,
} from "@honocube/contracts";
