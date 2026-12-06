const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Where a task runs: `cloudflare` is the Core Worker's Cron Trigger;
 * `teak-api` runs it from its own cron (apps/api-worker/src/background/sweeps.ts).
 */
export type CronRuntime = "cloudflare" | "teak-api";

/**
 * Which schedules the Core Worker runs: a task's `devSchedule` on the
 * development Worker (its `CRON_PROFILE` var), `schedule` everywhere else.
 */
export type CronProfile = "development" | "production";

export const CRONS = {
  // Runs on teak-api so a broken link to the Core Worker is still noticed.
  workflowDispatchWatchdog: {
    name: "workflow-dispatch-watchdog",
    schedule: "35 * * * *",
    everyMs: HOUR_MS,
    runsOn: "teak-api",
  },
  // Sends the previous hour's failed WorkOS sign-ins to PostHog as
  // `auth_failed`. teak-api holds the WorkOS API key.
  workosAuthFailures: {
    name: "workos-auth-failures",
    schedule: "20 * * * *",
    everyMs: HOUR_MS,
    runsOn: "teak-api",
  },
  // Pasted link jobs a week after they finish.
  cleanupFinishedLinkPastes: {
    name: "cleanup-finished-link-pastes",
    schedule: "0 3 * * *",
    everyMs: DAY_MS,
    runsOn: "teak-api",
  },
  // Folder rule runs a day after they start, when their undo ends.
  cleanupExpiredFolderRuleRuns: {
    name: "cleanup-expired-folder-rule-runs",
    schedule: "15 * * * *",
    everyMs: HOUR_MS,
    runsOn: "teak-api",
  },
  cleanupExpiredIdempotency: {
    name: "cleanup-expired-idempotency",
    schedule: "45 * * * *",
    everyMs: HOUR_MS,
    runsOn: "teak-api",
  },
  cleanupAbandonedImportUploads: {
    name: "cleanup-abandoned-import-uploads",
    schedule: "45 * * * *",
    everyMs: HOUR_MS,
    runsOn: "teak-api",
  },
  cleanupExpiredUploadSessions: {
    name: "cleanup-expired-upload-sessions",
    schedule: "45 * * * *",
    everyMs: HOUR_MS,
    runsOn: "teak-api",
  },
  cleanupSemanticSearchCache: {
    name: "cleanup-semantic-search-cache",
    schedule: "45 * * * *",
    everyMs: HOUR_MS,
    runsOn: "teak-api",
  },
  cleanupInboundEmailReceipts: {
    name: "cleanup-inbound-email-receipts",
    schedule: "0 3 * * *",
    everyMs: DAY_MS,
    runsOn: "teak-api",
  },
  cleanupOldDeletedCards: {
    name: "cleanup-old-deleted-cards",
    schedule: "0 2 * * *",
    everyMs: DAY_MS,
    runsOn: "teak-api",
  },
  cleanupExpiredExports: {
    name: "cleanup-expired-exports",
    schedule: "0 3 * * *",
    everyMs: DAY_MS,
    runsOn: "teak-api",
  },
  aiMetadataBackfill: {
    name: "ai-metadata-backfill",
    schedule: "0 */6 * * *",
    everyMs: 6 * HOUR_MS,
    runsOn: "teak-api",
  },
  sweepOrphanedObjects: {
    name: "sweep-orphaned-objects",
    schedule: "0 4 * * 1",
    everyMs: 7 * DAY_MS,
    runsOn: "teak-api",
  },
  // The Core Worker's one Cron Trigger (apps/core-worker/src/scheduled/cron.ts).
  sweepStalePendingUploads: {
    name: "sweep-stale-pending-uploads",
    schedule: "0 4 * * 1",
    everyMs: 7 * DAY_MS,
    runsOn: "cloudflare",
  },
  // Runs on each vault's alarm (apps/api-worker/src/background/dispatch.ts).
  reconcileWorkflows: {
    name: "reconcile-workflows",
    schedule: "45 * * * *",
    everyMs: HOUR_MS,
    runsOn: "teak-api",
  },
} as const satisfies Record<
  string,
  {
    devSchedule?: string;
    everyMs: number;
    name: string;
    runsOn: CronRuntime;
    schedule: string;
  }
>;

export type CronTask = keyof typeof CRONS;

export const cronTasksOn = (runtime: CronRuntime): CronTask[] =>
  (Object.keys(CRONS) as CronTask[]).filter(
    (task) => CRONS[task].runsOn === runtime
  );

type CronSpec = (typeof CRONS)[CronTask] & {
  devSchedule?: string;
};

export const cronProfile = (value: string | undefined): CronProfile =>
  value === "development" ? "development" : "production";

export const scheduleFor = (task: CronTask, profile: CronProfile): string => {
  const spec: CronSpec = CRONS[task];
  return profile === "development"
    ? (spec.devSchedule ?? spec.schedule)
    : spec.schedule;
};
