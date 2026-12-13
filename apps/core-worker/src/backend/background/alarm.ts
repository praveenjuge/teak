import { Effect } from "effect";
import type { WriteContext } from "../writes/context";
import { causeMessage } from "./causeMessage";
import type { BackgroundContext, BackgroundEnv } from "./context";
import {
  nextDispatchAt,
  outboxFlush,
  pruneOutbox,
  staleRunsReconcile,
} from "./dispatch";
import { EMBEDDING_ALARM_JOB } from "./embeddings";

export type AlarmReadContext = Pick<WriteContext, "docs" | "now" | "vault"> & {
  env: BackgroundEnv;
};

export interface AlarmJob {
  name: string;
  nextAt: (ctx: AlarmReadContext) => number | null;
  run: (bg: BackgroundContext) => Effect.Effect<void, unknown>;
}

const outbox: AlarmJob = {
  name: "outbox",
  nextAt: nextDispatchAt,
  run: (bg) =>
    Effect.gen(function* () {
      yield* outboxFlush(bg);
      yield* staleRunsReconcile(bg);
      yield* bg.writing(pruneOutbox);
    }),
};

export const ALARM_JOBS: AlarmJob[] = [outbox, EMBEDDING_ALARM_JOB];

/** Runs every job, each on its own: one that fails doesn't stop the rest. */
export const alarmJobs = Effect.fn("alarmJobs")(function* (
  bg: BackgroundContext
) {
  for (const job of ALARM_JOBS) {
    yield* job.run(bg).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("[vault] alarm job failed").pipe(
          Effect.annotateLogs({
            error: causeMessage(cause),
            job: job.name,
          })
        )
      )
    );
  }
});

export const runAlarmJobs = (bg: BackgroundContext): Promise<void> =>
  Effect.runPromise(alarmJobs(bg));

export const nextAlarmJobAt = (ctx: AlarmReadContext): number | null => {
  const times = ALARM_JOBS.map((job) => job.nextAt(ctx)).filter(
    (at): at is number => at !== null
  );
  return times.length > 0 ? Math.min(...times) : null;
};
