/**
 * @honocube/jobs — background jobs.
 *
 * Define jobs in code with `defineJob`, enqueue them with
 * `createJobs({ adapter }).enqueue(...)`, and consume through the
 * transport's own surface (Workers `queue` handler, the in-memory
 * adapter in dev/tests, or your own Redis/Kafka `QueueAdapter` +
 * runner loop). One registry serves every tenant; tenant context
 * propagates in the envelope and fails closed. Delivery is
 * at-least-once — handlers must be idempotent.
 */

export { createJobs } from "./client.js";
export type { CreateJobsOptions, JobsClient } from "./client.js";
export { createJobRunner } from "./runner.js";
export type { JobRunner, JobRunnerOptions, JobRunnerTuningOptions } from "./runner.js";
export {
  createMemoryQueueAdapter,
  createMemoryJobIdempotencyStore,
} from "./memory.js";
export type {
  MemoryQueueAdapter,
  MemoryQueueAdapterOptions,
  MemoryQueueScheduler,
  MemoryJobIdempotencyStoreOptions,
} from "./memory.js";
export {
  createCloudflareQueueAdapter,
  createCloudflareQueueHandler,
  CLOUDFLARE_QUEUE_MAX_DELAY_SECONDS,
  CLOUDFLARE_QUEUE_MAX_BATCH,
} from "./cloudflare.js";
export type {
  CloudflareQueueAdapterOptions,
  CloudflareQueueBatch,
  CloudflareQueueBinding,
  CloudflareQueueMessage,
} from "./cloudflare.js";
export {
  defineSchedule,
  nextCronRun,
  enqueueSchedule,
  runSchedules,
  scheduleSlotKey,
} from "./schedule.js";
export type { Schedule, ScheduleDefinition } from "./schedule.js";
export { createMemoryDeadLetterStore } from "./dead-letter.js";
export type { DeadLetterEntry, MemoryDeadLetterStore } from "./dead-letter.js";
export { createJobsPlugin } from "./plugin.js";
export type { JobsPlugin, JobsPluginOptions } from "./plugin.js";

// The contract surface, re-exported so application code imports jobs
// from one place. The definition site stays @honocube/contracts.
export {
  defineJob,
  createJobRegistry,
  createJobEnvelope,
  parseJobEnvelope,
  resolveJobRetryPolicy,
  jobRetryDelayMs,
  JobError,
  JobDefinitionError,
  JobTenantError,
  isJobError,
  nonRetryableJobError,
  DEFAULT_JOB_RETRY_POLICY,
} from "@honocube/contracts";
export type {
  EnqueueBatchItem,
  EnqueueOptions,
  EnqueueResult,
  JobContext,
  JobDefinition,
  JobDelivery,
  JobDispatchResult,
  JobDispatchStatus,
  JobDeadLetterReason,
  JobEnvelope,
  JobHandler,
  JobHandlerContext,
  JobIdempotencyStore,
  JobRegistry,
  JobRetryPolicy,
  JobTenantMode,
  Jobs,
  QueueAdapter,
  QueueSendBatchEntry,
  QueueSendOptions,
  QueueSendResult,
  ResolvedJobRetryPolicy,
} from "@honocube/contracts";
