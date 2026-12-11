import { and, eq, isNull, lt, sql } from "drizzle-orm";
import { Effect, Option, Schema } from "effect";
import { failureOf } from "../../boundary/entry";
import { consumeMessages, QueueVerdict } from "../../boundary/queue";
import { sendCronEvents } from "../../coreBackground";
import { gatedEnv } from "../../deletionGate";
import { errorMessage } from "../../errors";
import type { AnalyticsEventItem } from "../../protocol";
import { sweepStalePendingUploads } from "../../queues/r2Events";
import { GlobalDatabase, Queues, Vaults } from "../../services";
import { readSecret, settings } from "../../services/config";
import { reportBackgroundError } from "../../telemetry";
import type { BackgroundEnv as WorkerBackgroundEnv } from "../../workflows/runtime";
import { WorkosCallFailed } from "../account/workos";
import type { Env } from "../env";
import { apiIdempotencyKeys, sweepRuns, users } from "../global/schema";
import { BACKUP_TASK } from "../vault/backup";
import { workosClient } from "../workos/client";
import {
  type AuthFailure,
  parseWorkosAuthFailure,
  WORKOS_EVENTS_MAX_PAGES,
  WORKOS_EVENTS_PAGE_LIMIT,
  WORKOS_FAILED_EVENTS,
} from "./workosAuthFailures";

// The Worker's crons (the weekly pending-upload sweep, the dispatch watchdog,
// WorkOS's failed sign-ins and the per-account sweeps; `CRONS` in
// @teak/shared/cronSchedules), run from its Cron Trigger (`BACKEND_TICK`
// every 15 minutes), by the schedule below (`runCrons`). Work
// that spans accounts fans out:
// each tick that has per-account tasks records a run in D1 `sweep_runs`,
// queues one `SWEEPS` message per account naming the tasks, and the queue's
// consumer runs them in that account's vault (src/background/vaultSweeps.ts)
// and counts it done. Work outside any vault (expired idempotency keys,
// WorkOS's events) runs in the cron itself.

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
 * schedule in `CRONS`.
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

/** The accounts a sweep visits: every live owner D1 knows. */
const sweepAccounts = (after: string | null) =>
  GlobalDatabase.use((global) =>
    global.query((db) =>
      db
        .select({ teakUserId: users.teakUserId })
        .from(users)
        .where(
          and(
            isNull(users.deletedAt),
            after === null ? undefined : sql`${users.teakUserId} > ${after}`
          )
        )
        .orderBy(users.teakUserId)
        .limit(SEND_BATCH)
    )
  );

/** Queues the tick's per-account tasks, one message per account. */
export const startVaultSweep = Effect.fn("startVaultSweep")(function* (
  env: Pick<Env, "SWEEPS">,
  tasks: string[],
  now: number = Date.now()
) {
  if (tasks.length === 0 || !env.SWEEPS) {
    return null;
  }
  const global = yield* GlobalDatabase;
  const queues = yield* Queues;
  const runId = crypto.randomUUID();
  yield* global.query((db) =>
    db.insert(sweepRuns).values({
      done: 0,
      enqueued: 0,
      failed: 0,
      id: runId,
      startedAt: now,
      tasks,
    })
  );
  let enqueued = 0;
  let after: string | null = null;
  while (true) {
    const accounts: { teakUserId: string }[] = yield* sweepAccounts(after);
    if (accounts.length === 0) {
      break;
    }
    yield* queues.sendBatch(
      "SWEEPS",
      accounts.map(({ teakUserId }) => ({
        body: { runId, tasks, teakUserId } satisfies SweepMessage,
      }))
    );
    enqueued += accounts.length;
    const count = enqueued;
    yield* global.query((db) =>
      db
        .update(sweepRuns)
        .set({ enqueued: count })
        .where(eq(sweepRuns.id, runId))
    );
    after = accounts.at(-1)?.teakUserId ?? null;
    if (accounts.length < SEND_BATCH) {
      break;
    }
  }
  if (enqueued === 0) {
    yield* global.query((db) =>
      db
        .update(sweepRuns)
        .set({ finishedAt: now })
        .where(eq(sweepRuns.id, runId))
    );
  }
  return runId;
});

/** Counts one account's sweep done or failed, and closes the run. */
const recordSweep = (runId: string, ok: boolean) =>
  GlobalDatabase.use((global) =>
    global.query(async (db) => {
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
    })
  );

/** One `SWEEPS` message (`SweepMessage`). */
const SweepMessageBody = Schema.Struct({
  runId: Schema.String,
  tasks: Schema.Array(Schema.String),
  teakUserId: Schema.String,
});
const decodeSweepMessage = Schema.decodeUnknownOption(SweepMessageBody);

/** Deliveries an account's sweep gets before it counts as failed. */
const SWEEP_ATTEMPTS = 3;

/** Accounts swept at once, each in its own vault. */
const SWEEP_CONCURRENCY = 5;

/** The `SWEEPS` consumer: runs each account's tasks in its vault. */
export const handleSweepBatch = (
  batch: MessageBatch<unknown>
): Effect.Effect<void, never, GlobalDatabase | Vaults> =>
  consumeMessages(
    batch.messages,
    (message) =>
      Option.match(decodeSweepMessage(message.body), {
        // Not a sweep message: nothing to run.
        onNone: () => Effect.void,
        onSome: ({ runId, tasks, teakUserId }) =>
          Vaults.use((vaults) =>
            vaults.call(teakUserId, (vault) =>
              vault.runSweeps(teakUserId, [...tasks])
            )
          ).pipe(
            Effect.flatMap(({ failed }) =>
              recordSweep(runId, failed.length === 0)
            ),
            Effect.mapError((error) => ({ error, runId }))
          ),
      }),
    {
      concurrency: SWEEP_CONCURRENCY,
      onFailure: ({ error, runId }, message) =>
        Effect.logError("[sweep] account failed").pipe(
          Effect.annotateLogs({
            attempts: message.attempts,
            error: errorMessage(error.cause),
          }),
          Effect.andThen(
            message.attempts >= SWEEP_ATTEMPTS
              ? recordSweep(runId, false).pipe(
                  Effect.ignore,
                  Effect.as(QueueVerdict.ack)
                )
              : Effect.succeed(QueueVerdict.retry(60))
          )
        ),
    }
  );

const IDEMPOTENCY_BATCH = 500;
const IDEMPOTENCY_MAX_BATCHES = 20;

/** `startIdempotencyCleanup`: expired `/v1` idempotency keys go. */
export const cleanUpIdempotencyKeys = Effect.fn("cleanUpIdempotencyKeys")(
  function* (now: number = Date.now()) {
    const global = yield* GlobalDatabase;
    let deleted = 0;
    for (let batch = 0; batch < IDEMPOTENCY_MAX_BATCHES; batch += 1) {
      const expired = yield* global.query((db) =>
        db
          .select({ id: apiIdempotencyKeys.id })
          .from(apiIdempotencyKeys)
          .where(lt(apiIdempotencyKeys.expiresAt, now))
          .limit(IDEMPOTENCY_BATCH)
      );
      if (expired.length === 0) {
        break;
      }
      yield* global.query(async (db) => {
        for (const { id } of expired) {
          await db
            .delete(apiIdempotencyKeys)
            .where(eq(apiIdempotencyKeys.id, id));
        }
      });
      deleted += expired.length;
      if (expired.length < IDEMPOTENCY_BATCH) {
        break;
      }
    }
    return deleted;
  }
);

const HOUR_MS = 60 * 60 * 1000;

/** `listWorkosAuthFailures`: WorkOS's failed sign-ins in a range. */
const listAuthFailures = Effect.fnUntraced(function* (
  env: Env,
  rangeStart: Date,
  rangeEnd: Date
) {
  const failures: AuthFailure[] = [];
  const workos = workosClient(env);
  let after: string | undefined;
  for (let page = 0; page < WORKOS_EVENTS_MAX_PAGES; page += 1) {
    // Raw events: the SDK's event types leave out an OAuth failure's
    // `provider`. WorkOS takes either `range_start` or `after`, not both.
    const from = after;
    const { data: payload } = yield* Effect.tryPromise({
      try: () =>
        workos.get<{
          data?: unknown;
          list_metadata?: { after?: unknown };
        } | null>("/events", {
          query: {
            events: WORKOS_FAILED_EVENTS,
            limit: WORKOS_EVENTS_PAGE_LIMIT,
            range_end: rangeEnd.toISOString(),
            ...(from
              ? { after: from }
              : { range_start: rangeStart.toISOString() }),
          },
        }),
      catch: (cause) => new WorkosCallFailed({ cause }),
    });
    if (!Array.isArray(payload?.data)) {
      return yield* Effect.fail(new Error("workos_events_invalid"));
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
});

/**
 * `workosAuthFailures`: the previous whole hour's failed sign-ins, sent to
 * PostHog as `auth_failed`. Skipped without a WorkOS key or analytics.
 */
export const reportAuthFailures = Effect.fn("crons.reportAuthFailures")(
  function* (env: Env, scheduledTime: number) {
    if (
      !(
        readSecret(env, settings.workosApiKey) &&
        readSecret(env, settings.posthogProjectToken)?.trim()
      )
    ) {
      return 0;
    }
    const end = new Date(Math.floor(scheduledTime / HOUR_MS) * HOUR_MS);
    const failures = yield* listAuthFailures(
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
      const batch = items.slice(start, start + 100);
      yield* Effect.tryPromise(() => sendCronEvents(env, batch));
    }
    return items.length;
  }
);

/** What a scheduled run calls, swapped out in tests. */
export interface CronDeps {
  sweepStalePendingUploads?: typeof sweepStalePendingUploads;
}

/**
 * The Worker's Cron Triggers, every one: the jobs due at the tick
 * `scheduledTime` falls in, one after another. A job that fails is logged
 * and reported, and the rest still run, so this never fails.
 */
export const runCrons = (
  env: Env & WorkerBackgroundEnv,
  scheduledTime: number,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: CronDeps = {}
): Effect.Effect<void, never, GlobalDatabase | Queues> => {
  const tick = tickOf(scheduledTime);
  const jobs: [
    string,
    Effect.Effect<unknown, unknown, GlobalDatabase | Queues>,
  ][] = [];
  if (isDue(MONDAY_04, tick)) {
    jobs.push([
      "sweep-stale-pending-uploads",
      Effect.tryPromise(() =>
        (deps.sweepStalePendingUploads ?? sweepStalePendingUploads)(
          gatedEnv(env)
        )
      ).pipe(
        Effect.tap((summary) =>
          Effect.log("[cron] pending uploads swept").pipe(
            Effect.annotateLogs({ ...summary })
          )
        )
      ),
    ]);
  }
  jobs.push([
    "vault-sweep",
    startVaultSweep(env, dueVaultSweeps(scheduledTime)),
  ]);
  if (isDue(HOURLY_45, tick)) {
    jobs.push(["idempotency-cleanup", cleanUpIdempotencyKeys()]);
  }
  if (isDue(HOURLY_30, tick)) {
    jobs.push(["workos-auth-failures", reportAuthFailures(env, scheduledTime)]);
  }
  return Effect.forEach(
    jobs,
    ([task, job]) =>
      job.pipe(
        Effect.catchCause((cause) => {
          const failure = failureOf(cause);
          return Effect.logError("[cron] failed").pipe(
            Effect.annotateLogs({ error: errorMessage(failure), task }),
            Effect.andThen(
              Effect.promise(() =>
                reportBackgroundError(env, ctx, failure, { task }).catch(
                  () => undefined
                )
              )
            )
          );
        }),
        Effect.withSpan(`cron ${task}`)
      ),
    { discard: true }
  );
};
