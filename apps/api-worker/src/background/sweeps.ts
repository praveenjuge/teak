import { readResponseTextWithinLimit } from "@teak/convex/shared/boundedResponse";
import {
  type AuthFailure,
  parseWorkosAuthFailure,
  WORKOS_EVENTS_MAX_PAGES,
  WORKOS_EVENTS_PAGE_LIMIT,
  WORKOS_FAILED_EVENTS,
} from "@teak/convex/shared/workosAuthFailures";
import type { AnalyticsEventItem } from "@teak/files-protocol";
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Env } from "../env";
import * as globalSchema from "../global/schema";
import { apiIdempotencyKeys, sweepRuns, users } from "../global/schema";
import { cloudflareAccountIds } from "../router/accounts";
import { BACKUP_TASK } from "../vault/backup";
import { vaultFor } from "../vault/userVault";
import { workosRequest } from "../workos/api";
import {
  servesAllWrites,
  servesAnyWrites,
  servesWritesFor,
} from "../writeAccess";

// teak-api's crons: Convex's two (the dispatch watchdog, WorkOS's failed
// sign-ins) and the Core Worker's that call Convex today
// (`packages/convex/cronSchedules.ts`), run from teak-api's one Cron Trigger,
// every 15 minutes, by the schedule below. Work that spans accounts fans out:
// each tick that has per-account tasks records a run in D1 `sweep_runs`,
// queues one `SWEEPS` message per account naming the tasks, and the queue's
// consumer runs them in that account's vault (src/background/vaultSweeps.ts)
// and counts it done. Work outside any vault (expired idempotency keys,
// WorkOS's events) runs in the cron itself. Nothing runs where teak-api
// takes no writes.

/** One sweep message: an account and the tasks it runs. */
export interface SweepMessage {
  runId: string;
  tasks: string[];
  teakUserId: string;
}

interface Schedule {
  /** Hours of the day (UTC) it runs in; every hour when unset. */
  hours?: (hour: number) => boolean;
  /** The quarter-hour it runs at. */
  minute: 0 | 15 | 30 | 45;
  /** Day of the week (0 Sunday) it runs on; every day when unset. */
  weekday?: number;
}

const HOURLY_15: Schedule = { minute: 15 };
const HOURLY_30: Schedule = { minute: 30 };
const HOURLY_45: Schedule = { minute: 45 };
const DAILY_01: Schedule = { hours: (hour) => hour === 1, minute: 0 };
const DAILY_02: Schedule = { hours: (hour) => hour === 2, minute: 0 };
const DAILY_03: Schedule = { hours: (hour) => hour === 3, minute: 0 };
const EVERY_6H: Schedule = { hours: (hour) => hour % 6 === 0, minute: 0 };
const MONDAY_04: Schedule = {
  hours: (hour) => hour === 4,
  minute: 0,
  weekday: 1,
};

/**
 * Each per-account task and when it runs, on the quarter-hour nearest its
 * Convex or Core Worker schedule (`CRONS`).
 */
export const VAULT_SWEEP_SCHEDULE: Record<string, Schedule> = {
  aiMetadataBackfill: EVERY_6H,
  // The nightly backup, which the vault writes itself (src/vault/backup.ts).
  [BACKUP_TASK]: DAILY_01,
  cleanupAbandonedImportUploads: HOURLY_45,
  cleanupExpiredExports: DAILY_03,
  cleanupExpiredFolderRuleRuns: HOURLY_15,
  cleanupExpiredUploadSessions: HOURLY_45,
  cleanupFinishedLinkPastes: DAILY_03,
  cleanupInboundEmailReceipts: DAILY_03,
  cleanupOldDeletedCards: DAILY_02,
  cleanupSemanticSearchCache: HOURLY_45,
  sweepOrphanedObjects: MONDAY_04,
  sweepVectorLedger: MONDAY_04,
  workflowDispatchWatchdog: HOURLY_30,
};

const isDue = (schedule: Schedule, at: Date) =>
  at.getUTCMinutes() === schedule.minute &&
  (schedule.hours?.(at.getUTCHours()) ?? true) &&
  (schedule.weekday === undefined || at.getUTCDay() === schedule.weekday);

/** The tick a scheduled time falls in, to the quarter-hour. */
const tickOf = (scheduledTime: number) =>
  new Date(Math.floor(scheduledTime / (15 * 60_000)) * 15 * 60_000);

/** The per-account tasks due at a tick. */
export const dueVaultSweeps = (scheduledTime: number): string[] => {
  const tick = tickOf(scheduledTime);
  return Object.entries(VAULT_SWEEP_SCHEDULE)
    .filter(([, schedule]) => isDue(schedule, tick))
    .map(([task]) => task);
};

const SEND_BATCH = 100;

/**
 * The accounts a sweep visits: every live owner D1 knows where writes are on
 * for everyone (the local stacks), else the accounts on teak-api
 * (`accounts.backend = cloudflare`, src/router/accounts.ts).
 */
const sweepAccounts = async (
  env: Env,
  db: ReturnType<typeof drizzle<typeof globalSchema>>,
  after: string | null
) => {
  if (!servesAllWrites(env)) {
    const ids = await cloudflareAccountIds(env.GLOBAL_DB, after, SEND_BATCH);
    return ids.map((teakUserId) => ({ teakUserId }));
  }
  return await db
    .select({ teakUserId: users.teakUserId })
    .from(users)
    .where(
      and(
        isNull(users.deletedAt),
        after === null ? undefined : sql`${users.teakUserId} > ${after}`
      )
    )
    .orderBy(users.teakUserId)
    .limit(SEND_BATCH);
};

/** Queues the tick's per-account tasks, one message per account. */
export const startVaultSweep = async (
  env: Env,
  tasks: string[],
  now = Date.now()
): Promise<string | null> => {
  if (tasks.length === 0 || !env.SWEEPS) {
    return null;
  }
  const db = drizzle(env.GLOBAL_DB, { schema: globalSchema });
  const runId = crypto.randomUUID();
  await db.insert(sweepRuns).values({
    done: 0,
    enqueued: 0,
    failed: 0,
    id: runId,
    startedAt: now,
    tasks,
  });
  let enqueued = 0;
  let after: string | null = null;
  for (;;) {
    const accounts = await sweepAccounts(env, db, after);
    if (accounts.length === 0) {
      break;
    }
    await env.SWEEPS.sendBatch(
      accounts.map(({ teakUserId }) => ({
        body: { runId, tasks, teakUserId } satisfies SweepMessage,
      }))
    );
    enqueued += accounts.length;
    await db.update(sweepRuns).set({ enqueued }).where(eq(sweepRuns.id, runId));
    after = accounts.at(-1)?.teakUserId ?? null;
    if (accounts.length < SEND_BATCH) {
      break;
    }
  }
  if (enqueued === 0) {
    await db
      .update(sweepRuns)
      .set({ finishedAt: now })
      .where(eq(sweepRuns.id, runId));
  }
  return runId;
};

/** Counts one account's sweep done or failed, and closes the run. */
const recordSweep = async (env: Env, runId: string, ok: boolean) => {
  const db = drizzle(env.GLOBAL_DB, { schema: globalSchema });
  await db
    .update(sweepRuns)
    .set(
      ok
        ? { done: sql`${sweepRuns.done} + 1` }
        : { failed: sql`${sweepRuns.failed} + 1` }
    )
    .where(eq(sweepRuns.id, runId));
  await db
    .update(sweepRuns)
    .set({ finishedAt: Date.now() })
    .where(
      and(
        eq(sweepRuns.id, runId),
        isNull(sweepRuns.finishedAt),
        sql`${sweepRuns.done} + ${sweepRuns.failed} >= ${sweepRuns.enqueued}`
      )
    );
};

const isSweepMessage = (body: unknown): body is SweepMessage => {
  const value = body as Partial<SweepMessage> | null;
  return (
    typeof value?.runId === "string" &&
    typeof value.teakUserId === "string" &&
    Array.isArray(value.tasks) &&
    value.tasks.every((task) => typeof task === "string")
  );
};

/** The `SWEEPS` consumer: runs each account's tasks in its vault. */
export const handleSweepBatch = async (
  batch: MessageBatch<unknown>,
  env: Env
): Promise<void> => {
  for (const message of batch.messages) {
    if (
      !(
        isSweepMessage(message.body) &&
        (await servesWritesFor(env, message.body.teakUserId))
      )
    ) {
      message.ack();
      continue;
    }
    const { runId, tasks, teakUserId } = message.body;
    try {
      const { failed } = await vaultFor(env, teakUserId).runSweeps(
        teakUserId,
        tasks
      );
      await recordSweep(env, runId, failed.length === 0);
      message.ack();
    } catch (error) {
      console.error("[sweep] account failed", {
        attempts: message.attempts,
        error: error instanceof Error ? error.message : String(error),
      });
      if (message.attempts >= 3) {
        await recordSweep(env, runId, false);
        message.ack();
      } else {
        message.retry({ delaySeconds: 60 });
      }
    }
  }
};

const IDEMPOTENCY_BATCH = 500;
const IDEMPOTENCY_MAX_BATCHES = 20;

/** `startIdempotencyCleanup`: expired `/v1` idempotency keys go. */
export const cleanUpIdempotencyKeys = async (env: Env, now = Date.now()) => {
  const db = drizzle(env.GLOBAL_DB, { schema: globalSchema });
  let deleted = 0;
  for (let batch = 0; batch < IDEMPOTENCY_MAX_BATCHES; batch += 1) {
    const expired = await db
      .select({ id: apiIdempotencyKeys.id })
      .from(apiIdempotencyKeys)
      .where(lt(apiIdempotencyKeys.expiresAt, now))
      .limit(IDEMPOTENCY_BATCH);
    if (expired.length === 0) {
      break;
    }
    for (const { id } of expired) {
      await db.delete(apiIdempotencyKeys).where(eq(apiIdempotencyKeys.id, id));
    }
    deleted += expired.length;
    if (expired.length < IDEMPOTENCY_BATCH) {
      break;
    }
  }
  return deleted;
};

const HOUR_MS = 60 * 60 * 1000;

/** `listWorkosAuthFailures`: WorkOS's failed sign-ins in a range. */
const listAuthFailures = async (
  env: Env,
  rangeStart: Date,
  rangeEnd: Date
): Promise<AuthFailure[]> => {
  const failures: AuthFailure[] = [];
  let after: string | undefined;
  for (let page = 0; page < WORKOS_EVENTS_MAX_PAGES; page += 1) {
    // WorkOS takes either `range_start` or an `after` cursor, not both.
    const response = await workosRequest(env, "/events", {
      query: {
        events: WORKOS_FAILED_EVENTS,
        limit: String(WORKOS_EVENTS_PAGE_LIMIT),
        range_end: rangeEnd.toISOString(),
        ...(after ? { after } : { range_start: rangeStart.toISOString() }),
      },
    });
    if (!response.ok) {
      throw new Error(`workos_events_${response.status}`);
    }
    const body = await readResponseTextWithinLimit(response, 1024 * 1024);
    const payload = body
      ? (JSON.parse(body) as {
          data?: unknown;
          list_metadata?: { after?: unknown };
        })
      : null;
    if (!Array.isArray(payload?.data)) {
      throw new Error("workos_events_invalid");
    }
    for (const event of payload.data) {
      const failure = parseWorkosAuthFailure(event);
      if (failure) {
        failures.push(failure);
      }
    }
    const next = payload.list_metadata?.after;
    if (
      typeof next !== "string" ||
      !next ||
      next === after ||
      payload.data.length < WORKOS_EVENTS_PAGE_LIMIT
    ) {
      break;
    }
    after = next;
  }
  return failures;
};

/**
 * `workosAuthFailures`: the previous whole hour's failed sign-ins, sent to
 * PostHog as `auth_failed`. Skipped without a WorkOS key, analytics or the
 * Core Worker that sends them.
 */
export const reportAuthFailures = async (env: Env, scheduledTime: number) => {
  if (
    !(
      env.WORKOS_API_KEY &&
      env.POSTHOG_PROJECT_TOKEN?.trim() &&
      env.CORE_BACKGROUND
    )
  ) {
    return 0;
  }
  const end = new Date(Math.floor(scheduledTime / HOUR_MS) * HOUR_MS);
  const failures = await listAuthFailures(
    env,
    new Date(end.getTime() - HOUR_MS),
    end
  );
  const items: AnalyticsEventItem[] = failures.map((failure) => ({
    event: "auth_failed",
    properties: {
      error_code: failure.errorCode,
      error_message: failure.errorMessage,
      method: failure.method,
      os: failure.os,
      surface: "backend",
      workos_event_id: failure.eventId,
    },
    timestamp: failure.createdAt,
    type: "analytics-event",
    uuid: crypto.randomUUID(),
  }));
  for (let start = 0; start < items.length; start += 100) {
    await env.CORE_BACKGROUND.events(items.slice(start, start + 100));
  }
  return items.length;
};

/** Runs one tick of teak-api's background crons. */
export const runBackgroundCrons = async (
  env: Env,
  scheduledTime: number
): Promise<void> => {
  if (!(await servesAnyWrites(env))) {
    return;
  }
  const tick = tickOf(scheduledTime);
  const jobs: [string, () => Promise<unknown>][] = [
    ["vault sweep", () => startVaultSweep(env, dueVaultSweeps(scheduledTime))],
  ];
  // Work that belongs to no one account runs only where every account's
  // writes do: elsewhere Convex still runs it for everyone.
  if (servesAllWrites(env) && isDue(HOURLY_45, tick)) {
    jobs.push(["idempotency cleanup", () => cleanUpIdempotencyKeys(env)]);
  }
  if (servesAllWrites(env) && isDue(HOURLY_30, tick)) {
    jobs.push([
      "WorkOS auth failures",
      () => reportAuthFailures(env, scheduledTime),
    ]);
  }
  for (const [name, job] of jobs) {
    try {
      await job();
    } catch (error) {
      console.error("[cron] failed", {
        error: error instanceof Error ? error.message : String(error),
        job: name,
      });
    }
  }
};
