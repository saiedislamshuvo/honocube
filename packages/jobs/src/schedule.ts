/**
 * Scheduler/cron helper — define a recurring enqueue in code, trigger
 * it from the platform cron you already run.
 *
 * Honocube does not run a scheduler process: Cloudflare Cron
 * Triggers, VPS crontab, or any external timer calls
 * `enqueueSchedule(jobs, schedule)` (or `runSchedules` for several).
 * Each slot enqueues with idempotency key
 * `schedule:<name>:<slot-ISO>`, so a double-fired cron (two
 * instances, a retry) dedupes where the transport/runner supports
 * it, and handlers stay idempotent regardless (at-least-once).
 *
 * Cron expressions are standard 5-field UTC:
 * `minute hour day-of-month month day-of-week`, supporting `*`,
 * lists (`1,15`), ranges (`1-5`), and steps (`*\/15`, `1-30/2`).
 * Day-of-week 0 and 7 are Sunday. When both day-of-month and
 * day-of-week are restricted, standard cron OR semantics apply.
 */

import type {
  EnqueueOptions,
  EnqueueResult,
  JobDefinition,
  Jobs,
} from "@honocube/contracts";

export interface ScheduleDefinition<TPayload = unknown> {
  /** Unique schedule name, e.g. "nightly-cleanup". */
  name: string;
  /** 5-field cron expression, UTC. */
  cron: string;
  /** Job to enqueue (definition or registered name). */
  job: JobDefinition<TPayload, any> | string;
  /** Payload, or a factory receiving the slot time. */
  payload: TPayload | ((slot: Date) => TPayload);
  /** Tenant stamp for tenant-required jobs; omit for system jobs. */
  tenantId?: string;
  /** Extra enqueue options (idempotencyKey is always slot-derived). */
  enqueueOptions?: Omit<EnqueueOptions, "idempotencyKey" | "tenantId" | "delayMs" | "runAt">;
}

export interface Schedule<TPayload = unknown> extends ScheduleDefinition<TPayload> {
  /** Next slot strictly after `from` (default now), UTC. */
  nextRun(from?: Date): Date;
  /** True when `at` (default now) is a cron slot minute. */
  isDue(at?: Date): boolean;
}

interface CronField {
  values: Set<number>;
  restricted: boolean;
}

function parseField(
  raw: string,
  min: number,
  max: number,
  label: string
): CronField {
  const values = new Set<number>();
  for (const part of raw.split(",")) {
    const [range, stepRaw] = part.split("/");
    const step = stepRaw === undefined ? 1 : Number(stepRaw);
    if (!Number.isInteger(step) || step < 1) {
      throw new Error(`Cron ${label}: invalid step in "${part}".`);
    }
    let lo: number;
    let hi: number;
    if (range === "*") {
      lo = min;
      hi = max;
    } else if (range!.includes("-")) {
      const [a, b] = range!.split("-").map(Number);
      lo = a!;
      hi = b!;
    } else {
      lo = hi = Number(range);
    }
    if (
      !Number.isInteger(lo) || !Number.isInteger(hi) ||
      lo < min || hi > max || lo > hi
    ) {
      throw new Error(
        `Cron ${label}: "${part}" out of range ${min}-${max}.`
      );
    }
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return { values, restricted: raw !== "*" };
}

interface ParsedCron {
  minute: CronField;
  hour: CronField;
  dayOfMonth: CronField;
  month: CronField;
  dayOfWeek: CronField;
}

function parseCron(expression: string): ParsedCron {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(
      `Cron expression must have 5 fields (minute hour day-of-month month day-of-week), got ${JSON.stringify(expression)}.`
    );
  }
  const dow = parseField(fields[4]!, 0, 7, "day-of-week");
  if (dow.values.has(7)) {
    dow.values.delete(7);
    dow.values.add(0);
  }
  return {
    minute: parseField(fields[0]!, 0, 59, "minute"),
    hour: parseField(fields[1]!, 0, 23, "hour"),
    dayOfMonth: parseField(fields[2]!, 1, 31, "day-of-month"),
    month: parseField(fields[3]!, 1, 12, "month"),
    dayOfWeek: dow,
  };
}

function cronMatches(cron: ParsedCron, date: Date): boolean {
  if (!cron.minute.values.has(date.getUTCMinutes())) return false;
  if (!cron.hour.values.has(date.getUTCHours())) return false;
  if (!cron.month.values.has(date.getUTCMonth() + 1)) return false;
  const domMatch = cron.dayOfMonth.values.has(date.getUTCDate());
  const dowMatch = cron.dayOfWeek.values.has(date.getUTCDay());
  // Standard cron: both restricted -> OR; otherwise the restricted
  // field decides (an unrestricted field matches everything anyway).
  if (cron.dayOfMonth.restricted && cron.dayOfWeek.restricted) {
    return domMatch || dowMatch;
  }
  return domMatch && dowMatch;
}

/** Next cron slot strictly after `from`. Throws on a bad expression. */
export function nextCronRun(expression: string, from: Date = new Date()): Date {
  const cron = parseCron(expression);
  const candidate = new Date(from.getTime());
  candidate.setUTCSeconds(0, 0);
  candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);
  // 4 years of minutes covers Feb 29 schedules.
  const limit = 4 * 366 * 24 * 60;
  for (let i = 0; i < limit; i++) {
    if (cronMatches(cron, candidate)) return candidate;
    candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);
  }
  throw new Error(`Cron expression ${JSON.stringify(expression)} has no slot in 4 years.`);
}

/** Defines (and validates) a recurring schedule. */
export function defineSchedule<TPayload = unknown>(
  definition: ScheduleDefinition<TPayload>
): Schedule<TPayload> {
  if (!definition?.name?.trim()) {
    throw new Error("defineSchedule: name is required.");
  }
  const cron = parseCron(definition.cron); // validates eagerly
  return {
    ...definition,
    nextRun: (from = new Date()) => nextCronRun(definition.cron, from),
    isDue: (at = new Date()) => cronMatches(cron, at),
  };
}

/** Idempotency key for one schedule slot. */
export function scheduleSlotKey(name: string, slot: Date): string {
  const floored = new Date(slot.getTime());
  floored.setUTCSeconds(0, 0);
  return `schedule:${name}:${floored.toISOString()}`;
}

/**
 * Enqueues one schedule for the slot containing `at` (default now).
 * Call this from your cron handler; the slot idempotency key makes
 * double-fires dedupe where supported.
 */
export async function enqueueSchedule<TPayload = unknown>(
  jobs: Jobs,
  schedule: Schedule<TPayload>,
  at: Date = new Date()
): Promise<EnqueueResult> {
  const slot = new Date(at.getTime());
  slot.setUTCSeconds(0, 0);
  const payload =
    typeof schedule.payload === "function"
      ? (schedule.payload as (slot: Date) => TPayload)(slot)
      : schedule.payload;
  return jobs.enqueue(schedule.job as any, payload, {
    ...schedule.enqueueOptions,
    tenantId: schedule.tenantId,
    idempotencyKey: scheduleSlotKey(schedule.name, slot),
  });
}

/**
 * Enqueues every schedule due at `at` (default now); returns the
 * enqueue results keyed by schedule name. One cron entry point can
 * drive all schedules: Cloudflare `scheduled()` or a VPS crontab
 * line running a small script every minute.
 */
export async function runSchedules(
  jobs: Jobs,
  schedules: readonly Schedule<any>[],
  at: Date = new Date()
): Promise<Record<string, EnqueueResult>> {
  const results: Record<string, EnqueueResult> = {};
  for (const schedule of schedules) {
    if (schedule.isDue(at)) {
      results[schedule.name] = await enqueueSchedule(jobs, schedule, at);
    }
  }
  return results;
}
