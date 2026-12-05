import { internal } from "@teak/convex/_generated/api";
import {
  type CronHandler,
  type CronTask,
  cronProfile,
  cronTasksOn,
  scheduleFor,
} from "@teak/convex/cronSchedules";
import type { MaintenanceTask } from "@teak/files-protocol";
import { type ConvexRpc, convexSiteUrls, createConvexRpc } from "../convexRpc";
import { errorMessage } from "../errors";
import { enqueueAiBackfill } from "../queues/aiBackfill";
import { sweepStalePendingUploads } from "../queues/r2Events";
import { reportBackgroundError } from "../telemetry";
import { startMaintenanceTask } from "../workflows/maintenance";
import type { BackgroundEnv } from "../workflows/runtime";
import {
  cleanUpSearchCaches,
  expireImportUploads,
  expireUploadSessions,
  startIdempotencyCleanup,
} from "./hourlyCleanup";
import { reconcileWorkflows } from "./workflowReconcile";

export interface CronEnv extends BackgroundEnv {
  /** `development` on the development Worker; see `CronProfile`. */
  CRON_PROFILE?: string;
}

export interface CronDeps {
  convex?: (convexSiteUrl: string) => ConvexRpc;
  enqueueAiBackfill?: typeof enqueueAiBackfill;
  reconcileWorkflows?: typeof reconcileWorkflows;
  startMaintenanceTask?: typeof startMaintenanceTask;
  sweepStalePendingUploads?: typeof sweepStalePendingUploads;
}

type CloudflareCronTask = Exclude<CronTask, CronHandler>;

export const handleScheduled = async (
  controller: Pick<ScheduledController, "cron" | "scheduledTime">,
  env: CronEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: CronDeps = {}
): Promise<void> => {
  const convexFor = (url: string) =>
    deps.convex?.(url) ?? createConvexRpc(env, url);
  const now = new Date(controller.scheduledTime);
  const maintenance = (task: MaintenanceTask) => (url: string) =>
    (deps.startMaintenanceTask ?? startMaintenanceTask)(env, url, task, now);
  const withConvex =
    (task: (url: string, convex: ConvexRpc) => Promise<unknown>) =>
    (url: string) =>
      task(url, convexFor(url));

  const forEachDeployment = async (
    task: string,
    run: (url: string) => Promise<unknown>
  ) => {
    const urls = convexSiteUrls(env);
    // An async wrapper turns a synchronous throw into this deployment's
    // rejection, so one deployment never stops the others.
    const results = await Promise.allSettled(
      urls.map(async (url) => await run(url))
    );
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected") {
        console.error("[cron] task failed", {
          error: errorMessage(result.reason),
          task,
        });
        await reportBackgroundError(env, ctx, result.reason, {
          convexSiteUrl: urls[index] ?? "",
          cron: controller.cron,
          task,
        });
      }
    }
  };

  // Every task whose schedule is this trigger's runs; tasks that share a
  // schedule share its Cron Trigger.
  const runners: Record<CloudflareCronTask, () => Promise<unknown>> = {
    aiMetadataBackfill: () =>
      forEachDeployment(
        "ai-backfill",
        withConvex((url) =>
          (deps.enqueueAiBackfill ?? enqueueAiBackfill)(env, {
            convexSiteUrl: url,
          })
        )
      ),
    cleanupAbandonedImportUploads: () =>
      forEachDeployment(
        "cleanup-abandoned-import-uploads",
        withConvex(async (_url, convex) => {
          const expired = await expireImportUploads(env, convex);
          console.log("[cron] import uploads expired", { expired });
        })
      ),
    cleanupExpiredExports: () =>
      forEachDeployment("export-cleanup", maintenance("export-cleanup")),
    // Each of these two deletes one batch and, when rows are left, schedules
    // itself again in Convex.
    cleanupExpiredFolderRuleRuns: () =>
      forEachDeployment(
        "cleanup-expired-folder-rule-runs",
        withConvex(async (_url, convex) => {
          const report = await convex.mutation(
            internal.folder.rules.deleteExpiredFolderRuleRuns,
            {}
          );
          console.log("[cron] folder rule runs cleaned", report);
        })
      ),
    cleanupExpiredIdempotency: () =>
      forEachDeployment(
        "cleanup-expired-idempotency",
        withConvex(async (_url, convex) => {
          const report = await startIdempotencyCleanup(convex);
          console.log("[cron] idempotency cleanup", report);
        })
      ),
    cleanupExpiredUploadSessions: () =>
      forEachDeployment(
        "cleanup-expired-upload-sessions",
        withConvex(async (_url, convex) => {
          const cleaned = await expireUploadSessions(env, convex);
          console.log("[cron] upload sessions expired", { cleaned });
        })
      ),
    cleanupFinishedLinkPastes: () =>
      forEachDeployment(
        "cleanup-finished-link-pastes",
        withConvex(async (_url, convex) => {
          const report = await convex.mutation(
            internal.card.pasteLinks.sweepFinishedLinkPastes,
            {}
          );
          console.log("[cron] finished link pastes cleaned", report);
        })
      ),
    cleanupInboundEmailReceipts: () =>
      forEachDeployment("receipt-cleanup", maintenance("receipt-cleanup")),
    cleanupOldDeletedCards: () =>
      forEachDeployment("card-cleanup", maintenance("card-cleanup")),
    cleanupSemanticSearchCache: () =>
      forEachDeployment(
        "cleanup-semantic-search-cache",
        withConvex(async (_url, convex) => {
          const deleted = await cleanUpSearchCaches(convex);
          console.log("[cron] search caches cleaned", deleted);
        })
      ),
    reconcileWorkflows: () =>
      forEachDeployment(
        "reconcile-workflows",
        withConvex(async (_url, convex) => {
          const summary = await (deps.reconcileWorkflows ?? reconcileWorkflows)(
            env,
            convex
          );
          console.log("[cron] workflows reconciled", summary);
        })
      ),
    sweepOrphanedObjects: () =>
      forEachDeployment("orphan-sweep", maintenance("orphan-sweep")),
    sweepStalePendingUploads: () => sweepPendingUploads(env, ctx, deps),
  };
  const profile = cronProfile(env.CRON_PROFILE);
  const due = cronTasksOn("cloudflare").filter(
    (task) => scheduleFor(task, profile) === controller.cron
  ) as CloudflareCronTask[];
  if (due.length === 0) {
    console.error("[cron] no task", { cron: controller.cron });
    return;
  }
  await Promise.all(due.map((task) => runners[task]()));
};

const sweepPendingUploads = async (
  env: CronEnv,
  ctx: Pick<ExecutionContext, "waitUntil">,
  deps: CronDeps
) => {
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
