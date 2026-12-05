import type { WriteContext } from "../writes/context";
import type { BackgroundContext, BackgroundEnv } from "./context";
import {
  flushOutbox,
  nextDispatchAt,
  pruneOutbox,
  reconcileStaleRuns,
} from "./dispatch";
import { EMBEDDING_ALARM_JOB } from "./embeddings";

// The background work a vault's alarm runs, beside its vault tasks
// (src/writes/tasks.ts): each job says when it next needs the alarm and does
// its work when it fires. Jobs run only where teak-api takes writes
// (`servesBackgroundWork`), so a deployed teak-api that is still dark, whose
// vaults hold copies of Convex's rows, never acts on them.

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

/** Runs every job, each on its own: one that throws doesn't stop the rest. */
export const runAlarmJobs = async (bg: BackgroundContext): Promise<void> => {
  for (const job of ALARM_JOBS) {
    try {
      await job.run(bg);
    } catch (error) {
      console.error("[vault] alarm job failed", {
        error: error instanceof Error ? error.message : String(error),
        job: job.name,
      });
    }
  }
};

/** When the first job next needs the alarm. */
export const nextAlarmJobAt = (ctx: AlarmReadContext): number | null => {
  const times = ALARM_JOBS.map((job) => job.nextAt(ctx)).filter(
    (at): at is number => at !== null
  );
  return times.length > 0 ? Math.min(...times) : null;
};
