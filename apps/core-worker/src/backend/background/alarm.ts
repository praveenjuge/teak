import { Effect } from "effect";
import type { WriteContext } from "../writes/context";
import { causeMessage } from "./causeMessage";
import type { BackgroundContext, BackgroundEnv } from "./context";
import {
  flushOutbox,
  nextDispatchAt,
  pruneOutbox,
  reconcileStaleRuns,
} from "./dispatch";
import { EMBEDDING_ALARM_JOB } from "./embeddings";

// The background work a vault's alarm runs (the outbox, which runs its vault
// tasks too, and the embedding ledger): each job says when it next needs the
// alarm and does its work when it fires.

/** What a job reads to say when it next needs the alarm. */
export type AlarmReadContext = Pick<WriteContext, "docs" | "now" | "vault"> & {
  env: BackgroundEnv;
};

export interface AlarmJob {
  name: string;
  /** When the job next needs the alarm, or null when nothing waits. */
  nextAt: (ctx: AlarmReadContext) => number | null;
  run: (bg: BackgroundContext) => Promise<void>;
}

const outbox: AlarmJob = {
  name: "outbox",
  nextAt: nextDispatchAt,
  run: async (bg) => {
    await flushOutbox(bg);
    await reconcileStaleRuns(bg);
    await bg.write(pruneOutbox);
  },
};

export const ALARM_JOBS: AlarmJob[] = [outbox, EMBEDDING_ALARM_JOB];

/** Runs every job, each on its own: one that fails doesn't stop the rest. */
export const alarmJobs = Effect.fn("alarmJobs")(function* (
  bg: BackgroundContext
) {
  for (const job of ALARM_JOBS) {
    yield* Effect.promise(() => job.run(bg)).pipe(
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

/** `alarmJobs` as a Promise. */
export const runAlarmJobs = (bg: BackgroundContext): Promise<void> =>
  Effect.runPromise(alarmJobs(bg));

/** When the first job next needs the alarm. */
export const nextAlarmJobAt = (ctx: AlarmReadContext): number | null => {
  const times = ALARM_JOBS.map((job) => job.nextAt(ctx)).filter(
    (at): at is number => at !== null
  );
  return times.length > 0 ? Math.min(...times) : null;
};
