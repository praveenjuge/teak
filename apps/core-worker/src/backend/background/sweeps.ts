import { type Cause, Cron, Effect, Option, Schema } from "effect";
import { failureOf } from "../../boundary/entry";
import { consumeMessages, QueueVerdict } from "../../boundary/queue";
import { sendCronEvents } from "../../coreBackground";
import { gatedEnv } from "../../deletionGate";
import { errorMessage } from "../../errors";
import type { AnalyticsEventItem } from "../../protocol";
import { sweepStalePendingUploads } from "../../queues/r2Events";
import { GlobalDatabase, Queues, Vaults } from "../../services";
import { readSecret, settings } from "../../services/config";
import { randomUuid, uuidUnsafe } from "../../services/crypto";
import { asGlobalFailure } from "../../services/globalDatabase";
import { reportBackgroundError } from "../../telemetry";
import type { BackgroundEnv as WorkerBackgroundEnv } from "../../workflows/runtime";
import type { Env } from "../env";
import { BACKUP_TASK } from "../vault/backup";
import { workosCall } from "../workos/client";
import {
  type AuthFailure,
  parseWorkosAuthFailure,
  WORKOS_EVENTS_MAX_PAGES,
  WORKOS_EVENTS_PAGE_LIMIT,
  WORKOS_FAILED_EVENTS,
} from "./workosAuthFailures";

// The Worker's crons (the weekly pending-upload sweep, the dispatch watchdog,
// WorkOS's failed sign-ins and the per-account sweeps; `CRONS` in
// @teak/shared/cronSchedules), each a ClusterCron on the schedule below
// (`CRON_JOBS`, src/cluster/crons.ts) that the Cron Trigger only wakes. Work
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

/** A schedule: a UTC cron expression and the name its ClusterCron goes by. */
interface Schedule {
  readonly cron: string;
  readonly name: string;
}

const schedule = (name: string, cron: string): Schedule => ({ cron, name });

const HOURLY_30 = schedule("hourly-30", "30 * * * *");
/** 01:00, 07:00, 13:00 and 19:00 UTC: the only ticks that sweep accounts. */
const EVERY_6H = schedule("every-6h", "0 1,7,13,19 * * *");
const DAILY_01 = schedule("daily-01", "0 1 * * *");
const MONDAY_01 = schedule("monday-01", "0 1 * * 1");

/**
 * Each per-account task and when it runs. Every one shares the 6-hourly
 * ticks, the daily and weekly ones the 01:00 tick, so an account gets four
 * sweep messages a day: each round wakes every vault and runs the queue's
 * consumer once more per ten accounts.
 */
export const VAULT_SWEEP_SCHEDULE: Record<string, Schedule> = {
  aiMetadataBackfill: EVERY_6H,
  // The nightly backup, which the vault writes itself (src/vault/backup.ts).
  [BACKUP_TASK]: DAILY_01,
  cleanupAbandonedImportUploads: EVERY_6H,
  cleanupExpiredExports: DAILY_01,
  cleanupExpiredFolderRuleRuns: EVERY_6H,
  cleanupExpiredUploadSessions: EVERY_6H,
  cleanupFinishedLinkPastes: DAILY_01,
  cleanupInboundEmailReceipts: DAILY_01,
  cleanupOldDeletedCards: DAILY_01,
  cleanupSemanticSearchCache: EVERY_6H,
  sweepOrphanedObjects: MONDAY_01,
  sweepVectorLedger: MONDAY_01,
  workflowDispatchWatchdog: EVERY_6H,
};

const parsedCrons = new Map<string, Cron.Cron>();
/** The parsed UTC cron of a schedule. */
export const cronOf = (expression: string): Cron.Cron => {
  let parsed = parsedCrons.get(expression);
  if (!parsed) {
    parsed = Cron.parseUnsafe(expression, "UTC");
    parsedCrons.set(expression, parsed);
  }
  return parsed;
};

const isDue = (due: Schedule, at: Date) => Cron.match(cronOf(due.cron), at);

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
  GlobalDatabase.use(({ sql }) =>
    asGlobalFailure(
      sql<{
        teakUserId: string;
      }>`SELECT teak_user_id AS "teakUserId" FROM users WHERE deleted_at IS NULL${
        after === null ? sql`` : sql` AND teak_user_id > ${after}`
      } ORDER BY teak_user_id LIMIT ${SEND_BATCH}`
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
  const { sql } = yield* GlobalDatabase;
  const queues = yield* Queues;
  const runId = yield* randomUuid;
  yield* asGlobalFailure(
    sql`INSERT INTO sweep_runs ${sql.insert({
      done: 0,
      enqueued: 0,
      failed: 0,
      id: runId,
      started_at: now,
      tasks: JSON.stringify(tasks),
    })}`
  );
  let enqueued = 0;
  let after: string | null = null;
  while (true) {
    const accounts: readonly { teakUserId: string }[] =
      yield* sweepAccounts(after);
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
    yield* asGlobalFailure(
      sql`UPDATE sweep_runs SET enqueued = ${enqueued} WHERE id = ${runId}`
    );
    after = accounts.at(-1)?.teakUserId ?? null;
    if (accounts.length < SEND_BATCH) {
      break;
    }
  }
  if (enqueued === 0) {
    yield* asGlobalFailure(
      sql`UPDATE sweep_runs SET finished_at = ${now} WHERE id = ${runId}`
    );
  }
  return runId;
});

/** Counts one account's sweep done or failed, and closes the run. */
const recordSweep = (runId: string, ok: boolean) =>
  GlobalDatabase.use(({ sql }) =>
    asGlobalFailure(
      (ok
        ? sql`UPDATE sweep_runs SET done = done + 1 WHERE id = ${runId}`
        : sql`UPDATE sweep_runs SET failed = failed + 1 WHERE id = ${runId}`
      ).pipe(
        Effect.andThen(
          sql`UPDATE sweep_runs SET finished_at = ${Date.now()} WHERE id = ${runId} AND finished_at IS NULL AND done + failed >= enqueued`
        )
      )
    )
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
    const { sql } = yield* GlobalDatabase;
    let deleted = 0;
    for (let batch = 0; batch < IDEMPOTENCY_MAX_BATCHES; batch += 1) {
      const expired = yield* asGlobalFailure(
        sql<{
          id: string;
        }>`SELECT id FROM api_idempotency_keys WHERE expires_at < ${now} LIMIT ${IDEMPOTENCY_BATCH}`
      );
      if (expired.length === 0) {
        break;
      }
      yield* Effect.forEach(
        expired,
        ({ id }) =>
          asGlobalFailure(
            sql`DELETE FROM api_idempotency_keys WHERE id = ${id}`
          ),
        { discard: true }
      );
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
  let after: string | undefined;
  for (let page = 0; page < WORKOS_EVENTS_MAX_PAGES; page += 1) {
    // Raw events: the SDK's event types leave out an OAuth failure's
    // `provider`. WorkOS takes either `range_start` or `after`, not both.
    const from = after;
    const { data: payload } = yield* workosCall(env, (workos) =>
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
      })
    );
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
      uuid: uuidUnsafe(),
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

/** One of the Worker's scheduled jobs: its name, schedule and work. */
export interface CronJob {
  readonly name: string;
  readonly run: (
    env: Env & WorkerBackgroundEnv,
    scheduledTime: number,
    deps?: CronDeps
  ) => Effect.Effect<unknown, unknown, GlobalDatabase | Queues>;
  readonly schedule: Schedule;
}

/**
 * Every scheduled job: the per-account sweep (the tasks due at its tick
 * fan out to every account), the weekly pending-upload sweep and
 * WorkOS's failed sign-ins. Each runs as its own `ClusterCron`
 * (src/cluster/crons.ts); `runCrons` runs the ones due at a tick.
 */
export const CRON_JOBS: readonly CronJob[] = [
  // One sweep per tick, with every task due then, so an account gets one
  // message a tick.
  {
    name: "vault-sweep",
    schedule: EVERY_6H,
    run: (env, scheduledTime) =>
      startVaultSweep(env, dueVaultSweeps(scheduledTime)),
  },
  {
    name: "sweep-stale-pending-uploads",
    schedule: MONDAY_01,
    run: (env, _scheduledTime, deps = {}) =>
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
  },
  {
    name: "workos-auth-failures",
    schedule: HOURLY_30,
    run: (env, scheduledTime) => reportAuthFailures(env, scheduledTime),
  },
];

/** Logs and reports a failed job; never fails. */
export const reportCronFailure = (
  env: Env & WorkerBackgroundEnv,
  task: string,
  cause: Cause.Cause<unknown>,
  waitUntil?: Pick<ExecutionContext, "waitUntil">
) => {
  const failure = failureOf(cause);
  return Effect.logError("[cron] failed").pipe(
    Effect.annotateLogs({ error: errorMessage(failure), task }),
    Effect.andThen(
      Effect.promise(() =>
        reportBackgroundError(env, waitUntil, failure, { task }).catch(
          () => undefined
        )
      )
    )
  );
};

/**
 * The jobs due at the tick `scheduledTime` falls in, one after another. A
 * job that fails is logged and reported, and the rest still run, so this
 * never fails. In the Worker each job is its own ClusterCron
 * (src/cluster/crons.ts); this runs a tick's jobs in one go, for tests.
 */
export const runCrons = (
  env: Env & WorkerBackgroundEnv,
  scheduledTime: number,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: CronDeps = {}
): Effect.Effect<void, never, GlobalDatabase | Queues> => {
  const tick = tickOf(scheduledTime);
  return Effect.forEach(
    CRON_JOBS.filter((job) => isDue(job.schedule, tick)),
    (job) =>
      job.run(env, scheduledTime, deps).pipe(
        Effect.catchCause((cause) =>
          reportCronFailure(env, job.name, cause, ctx)
        ),
        Effect.withSpan(`cron ${job.name}`)
      ),
    { discard: true }
  );
};
