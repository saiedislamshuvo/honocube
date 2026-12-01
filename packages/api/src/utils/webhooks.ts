/**
 * Stateless webhook signing/matching utilities — the single copies live in
 * `@honocube/contracts` (RFC 0003 Phase 3.2). Re-exported here so the public
 * `@honocube/api` surface keeps the pure helpers; the delivery pipeline,
 * registry and admin routes moved to `@honocube/webhooks`.
 * (VerifyWebhookSignature* are re-exported from types.ts — one home per name.)
 */

export {
  generateWebhookSecret,
  signWebhookPayload,
  verifyWebhookSignature,
  isWebhookEventMatch,
} from "@honocube/contracts";
