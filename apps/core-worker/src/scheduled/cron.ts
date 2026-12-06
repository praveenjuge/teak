import { cronProfile, scheduleFor } from "@teak/shared/cronSchedules";
import { errorMessage } from "../errors";
import { sweepStalePendingUploads } from "../queues/r2Events";
import { reportBackgroundError } from "../telemetry";
import type { BackgroundEnv } from "../workflows/runtime";

// The Core Worker's own Cron Trigger: the weekly sweep of uploads left
// pending in R2. Every other background job (cleanups, the AI backfill, the
// orphan sweep) runs per account in the backend (apps/core-worker/src/backend/
// background/sweeps.ts).

export interface CronEnv extends BackgroundEnv {
  /** `development` on the development Worker; see `CronProfile`. */
  CRON_PROFILE?: string;
}

export interface CronDeps {
  sweepStalePendingUploads?: typeof sweepStalePendingUploads;
}

export const handleScheduled = async (
  controller: Pick<ScheduledController, "cron" | "scheduledTime">,
  env: CronEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: CronDeps = {}
): Promise<void> => {
  const schedule = scheduleFor(
    "sweepStalePendingUploads",
    cronProfile(env.CRON_PROFILE)
  );
  if (controller.cron !== schedule) {
    console.error("[cron] no task", { cron: controller.cron });
    return;
  }
  try {
    const summary = await (
      deps.sweepStalePendingUploads ?? sweepStalePendingUploads
    )(env);
    console.log("[cron] pending uploads swept", summary);
  } catch (error) {
    console.error("[cron] pending upload sweep failed", {
      error: errorMessage(error),
    });
    await reportBackgroundError(env, ctx, error, {
      task: "sweep-stale-pending-uploads",
    });
  }
};
