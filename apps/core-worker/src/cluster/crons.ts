import { Context, DateTime, Effect, Layer } from "effect";
import { ClusterCron } from "effect/cluster";
import {
  CRON_JOBS,
  type CronJob,
  cleanUpIdempotencyKeys,
  cronOf,
  reportCronFailure,
} from "../backend/background/sweeps";
import type { Env } from "../backend/env";
import type { BackgroundEnv } from "../workflows/runtime";

// Every scheduled job runs as its own ClusterCron: a cluster singleton per
// job sets the object's alarm for its next run, so each job's schedule sits
// next to its code (`CRON_JOBS` in backend/background/sweeps.ts) instead of
// in a 15-minute fan-out. The Worker's Cron Trigger only wakes them
// (`wakeClusterCrons`), which also restarts a lost schedule.

/** The Worker's `env`, as the jobs read it. */
export class ClusterCronEnv extends Context.Service<
  ClusterCronEnv,
  Env & BackgroundEnv
>()("teak/cluster/ClusterCronEnv") {}

/** Expired idempotency keys, deleted at :45 every hour. */
const IDEMPOTENCY_CLEANUP = "idempotency-cleanup";

const idempotencyCleanup = ClusterCron.make({
  name: IDEMPOTENCY_CLEANUP,
  cron: cronOf("45 * * * *"),
  execute: cleanUpIdempotencyKeys().pipe(
    Effect.tap((deleted) =>
      Effect.log("[cluster] idempotency keys cleaned up").pipe(
        Effect.annotateLogs({ deleted })
      )
    ),
    Effect.asVoid,
    Effect.withSpan(`cron ${IDEMPOTENCY_CLEANUP}`)
  ),
});

/** One `CRON_JOBS` job as a ClusterCron; a failure is logged and reported. */
const clusterCronOf = (job: CronJob) =>
  ClusterCron.make({
    name: job.name,
    cron: cronOf(job.schedule.cron),
    execute: Effect.gen(function* () {
      const env = yield* ClusterCronEnv;
      const scheduledAt = yield* ClusterCron.CurrentScheduledTime;
      yield* job.run(env, DateTime.toEpochMillis(scheduledAt)).pipe(
        Effect.andThen(
          Effect.log("[cluster] cron ran").pipe(
            Effect.annotateLogs({
              cron: job.name,
              scheduledAt: DateTime.formatIso(scheduledAt),
            })
          )
        ),
        Effect.catchCause((cause) => reportCronFailure(env, job.name, cause))
      );
    }).pipe(Effect.withSpan(`cron ${job.name}`)),
  });

/** Every ClusterCron's name, for the Cron Trigger to wake. */
export const CLUSTER_CRONS: readonly string[] = [
  IDEMPOTENCY_CLEANUP,
  ...CRON_JOBS.map((job) => job.name),
];

/** Every ClusterCron, registered with the cluster. */
export const clusterCronsLayer = Layer.mergeAll(
  idempotencyCleanup,
  ...CRON_JOBS.map(clusterCronOf)
);
