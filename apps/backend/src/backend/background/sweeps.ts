import { BACKEND_TICK } from "@teak/shared/service/cronSchedules";
import { type Cause, Clock, Cron, Effect, Schedule, Schema } from "effect";
import { failureOf } from "../../boundary/entry";
import { sendCronEvents } from "../../ops/coreBackground";
import { gatedEnv } from "../../deletionGate/deletionGate";
import { errorMessage } from "../../errors";
import type { AnalyticsEventItem } from "../../protocol";
import { sweepStalePendingUploads } from "../../queues/r2Events";
import { GlobalDatabase, Vaults } from "../../services";
import { readSecret, settings } from "../../services/config";
import { randomUuid, uuidUnsafe } from "../../services/crypto";
import { asGlobalFailure } from "../../services/globalDatabase";
import { reportBackgroundError } from "../../telemetry/telemetry";
import type { BackgroundEnv as WorkerBackgroundEnv } from "../../workflows/runtime";
import type { Env } from "../env";
import { BACKUP_TASK } from "../vault/backup";
import { runRestoreDrill } from "../vault/restoreDrill";
import { workosEvents } from "../workos/client";
import {
  type AuthFailure,
  parseWorkosAuthFailure,
  WORKOS_EVENTS_MAX_PAGES,
  WORKOS_EVENTS_PAGE_LIMIT,
  WORKOS_FAILED_EVENTS,
} from "./workosAuthFailures";

// The Worker's timed jobs (`CRON_JOBS`). The one Cron Trigger ticks every
// 15 minutes (`BACKEND_TICK` in @teak/shared/service/cronSchedules) and `runCrons`
// runs the jobs due at that tick. Work each account does for itself (the
// tasks in `VAULT_SWEEP_SCHEDULE`) runs in its vault: a sweep calls every
// account's vault with the tasks that are due (src/backend/background/vaultSweeps.ts)
// and notes how far it got in D1 `sweep_runs`, so a later tick picks up one
// that was cut short.

interface JobSchedule {
  readonly cron: string;
  readonly name: string;
}

const schedule = (name: string, cron: string): JobSchedule => ({ cron, name });

const EVERY_TICK = schedule("every-tick", BACKEND_TICK);
const HOURLY_30 = schedule("hourly-30", "30 * * * *");
const HOURLY_45 = schedule("hourly-45", "45 * * * *");
const EVERY_6H = schedule("every-6h", "0 1,7,13,19 * * *");
const DAILY_01 = schedule("daily-01", "0 1 * * *");
const MONDAY_01 = schedule("monday-01", "0 1 * * 1");
const MONDAY_09 = schedule("monday-09", "0 9 * * 1");

export const VAULT_SWEEP_SCHEDULE: Record<string, JobSchedule> = {
  // First: its runs do the AI steps too, so the AI backfill skips those cards.
  retryFailedLinks: EVERY_6H,
  aiMetadataBackfill: EVERY_6H,
  [BACKUP_TASK]: DAILY_01,
  cleanupAbandonedImportUploads: EVERY_6H,
  cleanupExpiredExports: DAILY_01,
  cleanupExpiredFolderRuleRuns: EVERY_6H,
  cleanupExpiredUploadSessions: EVERY_6H,
  cleanupFinishedLinkPastes: DAILY_01,
  cleanupIdempotencyKeys: DAILY_01,
  cleanupInboundEmailReceipts: DAILY_01,
  cleanupOldDeletedCards: DAILY_01,
  cleanupSemanticSearchCache: EVERY_6H,
  sweepOrphanedObjects: MONDAY_01,
  sweepVectorLedger: MONDAY_01,
  workflowDispatchWatchdog: EVERY_6H,
  sweepSavedLinks: EVERY_6H,
};

const parsedCrons = new Map<string, Cron.Cron>();
export const cronOf = (expression: string): Cron.Cron => {
  let parsed = parsedCrons.get(expression);
  if (!parsed) {
    parsed = Cron.parseUnsafe(expression, "UTC");
    parsedCrons.set(expression, parsed);
  }
  return parsed;
};

const isDue = (due: JobSchedule, at: Date) => Cron.match(cronOf(due.cron), at);

const tickOf = (scheduledTime: number) =>
  new Date(Math.floor(scheduledTime / (15 * 60_000)) * 15 * 60_000);

export const dueVaultSweeps = (scheduledTime: number): string[] => {
  const tick = tickOf(scheduledTime);
  return Object.entries(VAULT_SWEEP_SCHEDULE)
    .filter(([, schedule]) => isDue(schedule, tick))
    .map(([task]) => task);
};

const SWEEP_PAGE = 100;
const SWEEP_CONCURRENCY = 10;
const SWEEP_RETRIES = 2;
const SWEEP_RETRY_DELAY = "20 seconds";
const ACCOUNT_SWEEP_TIMEOUT = "4 minutes";

const sweepAccounts = (offset: number) =>
  GlobalDatabase.use(({ sql }) =>
    asGlobalFailure(
      sql<{
        teakUserId: string;
      }>`SELECT teak_user_id AS "teakUserId" FROM users WHERE deleted_at IS NULL ORDER BY teak_user_id LIMIT ${SWEEP_PAGE} OFFSET ${offset}`
    )
  );

/** One account's due tasks, in its vault. Whether they all succeeded. */
const sweepAccount = (tasks: readonly string[], teakUserId: string) =>
  Vaults.use((vaults) =>
    vaults.call(teakUserId, (vault) => vault.runSweeps(teakUserId, [...tasks]))
  ).pipe(
    Effect.timeout(ACCOUNT_SWEEP_TIMEOUT),
    Effect.tapError((error) =>
      Effect.logError("[sweep] account failed").pipe(
        Effect.annotateLogs({
          error: errorMessage("cause" in error ? error.cause : error),
        })
      )
    ),
    // A deploy resets every vault, so a call it cut off gets another try.
    Effect.retry({
      schedule: Schedule.spaced(SWEEP_RETRY_DELAY),
      times: SWEEP_RETRIES,
    }),
    Effect.map(({ failed }) => failed.length === 0),
    Effect.orElseSucceed(() => false)
  );

/**
 * Sweeps the accounts from `offset` on, a page at a time in ID order.
 * `sweep_runs.enqueued` counts the accounts of finished pages, which is also
 * where a resumed run starts.
 */
const sweepFrom = Effect.fn("sweepFrom")(function* (
  runId: string,
  tasks: readonly string[],
  offset: number
) {
  const { sql } = yield* GlobalDatabase;
  let swept = offset;
  while (true) {
    const accounts: readonly { teakUserId: string }[] =
      yield* sweepAccounts(swept);
    const results = yield* Effect.forEach(
      accounts,
      ({ teakUserId }) => sweepAccount(tasks, teakUserId),
      { concurrency: SWEEP_CONCURRENCY }
    );
    const done = results.filter(Boolean).length;
    swept += accounts.length;
    const last = accounts.length < SWEEP_PAGE;
    const now = yield* Clock.currentTimeMillis;
    yield* asGlobalFailure(
      sql`UPDATE sweep_runs SET enqueued = ${swept}, done = done + ${done}, failed = failed + ${accounts.length - done}, finished_at = ${last ? now : null} WHERE id = ${runId}`
    );
    if (last) {
      return;
    }
  }
});

export const runVaultSweep = Effect.fn("runVaultSweep")(function* (
  tasks: readonly string[]
) {
  if (tasks.length === 0) {
    return;
  }
  const { sql } = yield* GlobalDatabase;
  const runId = yield* randomUuid;
  yield* asGlobalFailure(
    sql`INSERT INTO sweep_runs ${sql.insert({
      done: 0,
      enqueued: 0,
      failed: 0,
      id: runId,
      started_at: yield* Clock.currentTimeMillis,
      tasks: JSON.stringify(tasks),
    })}`
  );
  yield* sweepFrom(runId, tasks, 0);
});

// A Cron Trigger's run ends within 15 minutes, so an unfinished sweep older
// than that was cut short. The next round does the same work, so one from
// before it is left alone.
const SWEEP_CUT_SHORT_MS = 16 * 60 * 1000;
const SWEEP_TOO_OLD_MS = 5 * 60 * 60 * 1000;
const decodeTasks = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String))
);

/** Carries on a sweep whose run ended before it reached every account. */
export const resumeVaultSweep = Effect.fn("resumeVaultSweep")(function* () {
  const { sql } = yield* GlobalDatabase;
  const now = yield* Clock.currentTimeMillis;
  const [cutShort] = yield* asGlobalFailure(
    sql<{
      enqueued: number;
      id: string;
      tasks: string;
    }>`SELECT id, tasks, enqueued FROM sweep_runs WHERE finished_at IS NULL AND started_at < ${now - SWEEP_CUT_SHORT_MS} AND started_at > ${now - SWEEP_TOO_OLD_MS} ORDER BY started_at DESC LIMIT 1`
  );
  if (!cutShort) {
    return;
  }
  yield* Effect.logWarning("[sweep] resuming a sweep that was cut short").pipe(
    Effect.annotateLogs({ runId: cutShort.id, swept: cutShort.enqueued })
  );
  yield* sweepFrom(
    cutShort.id,
    yield* decodeTasks(cutShort.tasks),
    cutShort.enqueued
  );
});

const IDEMPOTENCY_BATCH = 500;
const IDEMPOTENCY_MAX_BATCHES = 20;

/**
 * `startIdempotencyCleanup`: expired `/v1` idempotency keys go from D1, which
 * has only those from before vaults kept their own (cards/v1/idempotency.ts).
 */
export const cleanUpIdempotencyKeys = Effect.fn("cleanUpIdempotencyKeys")(
  function* () {
    const now = yield* Clock.currentTimeMillis;
    const { sql } = yield* GlobalDatabase;
    let deleted = 0;
    for (let batch = 0; batch < IDEMPOTENCY_MAX_BATCHES; batch += 1) {
      // One statement: a key renewed by a new request meanwhile is kept.
      const gone = yield* asGlobalFailure(
        sql<{
          id: string;
        }>`DELETE FROM api_idempotency_keys WHERE id IN (SELECT id FROM api_idempotency_keys WHERE expires_at < ${now} LIMIT ${IDEMPOTENCY_BATCH}) RETURNING id`
      );
      deleted += gone.length;
      if (gone.length < IDEMPOTENCY_BATCH) {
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
  for (let read = 0; read < WORKOS_EVENTS_MAX_PAGES; read += 1) {
    const page = yield* workosEvents(env, {
      events: WORKOS_FAILED_EVENTS,
      limit: WORKOS_EVENTS_PAGE_LIMIT,
      range_end: rangeEnd.toISOString(),
      ...(after ? { after } : { range_start: rangeStart.toISOString() }),
    });
    for (const event of page.data) {
      const failure = parseWorkosAuthFailure(event);
      if (failure) {
        failures.push(failure);
      }
    }
    const next = page.list_metadata?.after;
    if (
      !next ||
      next === after ||
      page.data.length < WORKOS_EVENTS_PAGE_LIMIT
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
    if (!(
      readSecret(env, settings.workosApiKey) &&
      readSecret(env, settings.posthogProjectToken)?.trim()
    )) {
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
      yield* sendCronEvents(env, batch);
    }
    return items.length;
  }
);

export interface CronDeps {
  sweepStalePendingUploads?: typeof sweepStalePendingUploads;
}

export interface CronJob {
  readonly name: string;
  readonly run: (
    env: Env & WorkerBackgroundEnv,
    scheduledTime: number,
    deps?: CronDeps
  ) => Effect.Effect<unknown, unknown, GlobalDatabase | Vaults>;
  readonly schedule: JobSchedule;
}

/** Every timed job. `runCrons` runs the ones due at a tick. */
export const CRON_JOBS: readonly CronJob[] = [
  {
    name: "vault-sweep",
    schedule: EVERY_6H,
    run: (_env, scheduledTime) => runVaultSweep(dueVaultSweeps(scheduledTime)),
  },
  {
    name: "vault-sweep-resume",
    schedule: EVERY_TICK,
    run: () => resumeVaultSweep(),
  },
  {
    name: "idempotency-cleanup",
    schedule: HOURLY_45,
    run: () => cleanUpIdempotencyKeys(),
  },
  {
    name: "sweep-stale-pending-uploads",
    schedule: MONDAY_01,
    run: (env, _scheduledTime, deps = {}) =>
      (deps.sweepStalePendingUploads ?? sweepStalePendingUploads)(
        gatedEnv(env)
      ).pipe(
        Effect.tap((summary) =>
          Effect.log("[cron] pending uploads swept").pipe(
            Effect.annotateLogs({ ...summary })
          )
        )
      ),
  },
  {
    name: "restore-practice",
    schedule: MONDAY_09,
    run: (env) => runRestoreDrill(env),
  },
  {
    name: "workos-auth-failures",
    schedule: HOURLY_30,
    run: (env, scheduledTime) => reportAuthFailures(env, scheduledTime),
  },
];

/** Logs and reports a failed job; never fails. */
const reportCronFailure = (
  env: Env & WorkerBackgroundEnv,
  task: string,
  cause: Cause.Cause<unknown>,
  waitUntil: Pick<ExecutionContext, "waitUntil">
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
 * The jobs due at the tick `scheduledTime` falls in, side by side, so a long
 * sweep holds up nothing else. A job that fails is logged and reported, and
 * the rest still run, so this never fails.
 */
export const runCrons = (
  env: Env & WorkerBackgroundEnv,
  scheduledTime: number,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: CronDeps = {}
): Effect.Effect<void, never, GlobalDatabase | Vaults> => {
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
    { concurrency: "unbounded", discard: true }
  );
};
