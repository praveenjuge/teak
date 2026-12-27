const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export const BACKEND_TICK = "*/15 * * * *";

export const CRONS = {
  // Notices outbox rows that never started their Workflow.
  workflowDispatchWatchdog: {
    name: "workflow-dispatch-watchdog",
    schedule: "0 1,7,13,19 * * *",
    everyMs: 6 * HOUR_MS,
  },
  // Sends the previous hour's failed WorkOS sign-ins to PostHog as
  // `auth_failed`.
  workosAuthFailures: {
    name: "workos-auth-failures",
    schedule: "20 * * * *",
    everyMs: HOUR_MS,
  },
  cleanupFinishedLinkPastes: {
    name: "cleanup-finished-link-pastes",
    schedule: "0 1 * * *",
    everyMs: DAY_MS,
  },
  cleanupExpiredFolderRuleRuns: {
    name: "cleanup-expired-folder-rule-runs",
    schedule: "0 1,7,13,19 * * *",
    everyMs: 6 * HOUR_MS,
  },
  cleanupExpiredIdempotency: {
    name: "cleanup-expired-idempotency",
    schedule: "45 * * * *",
    everyMs: HOUR_MS,
  },
  cleanupAbandonedImportUploads: {
    name: "cleanup-abandoned-import-uploads",
    schedule: "0 1,7,13,19 * * *",
    everyMs: 6 * HOUR_MS,
  },
  cleanupExpiredUploadSessions: {
    name: "cleanup-expired-upload-sessions",
    schedule: "0 1,7,13,19 * * *",
    everyMs: 6 * HOUR_MS,
  },
  cleanupSemanticSearchCache: {
    name: "cleanup-semantic-search-cache",
    schedule: "0 1,7,13,19 * * *",
    everyMs: 6 * HOUR_MS,
  },
  cleanupInboundEmailReceipts: {
    name: "cleanup-inbound-email-receipts",
    schedule: "0 1 * * *",
    everyMs: DAY_MS,
  },
  cleanupOldDeletedCards: {
    name: "cleanup-old-deleted-cards",
    schedule: "0 1 * * *",
    everyMs: DAY_MS,
  },
  cleanupExpiredExports: {
    name: "cleanup-expired-exports",
    schedule: "0 1 * * *",
    everyMs: DAY_MS,
  },
  aiMetadataBackfill: {
    name: "ai-metadata-backfill",
    schedule: "0 1,7,13,19 * * *",
    everyMs: 6 * HOUR_MS,
  },
  // Marks saved links whose page is gone and saves the copies that are missing.
  sweepSavedLinks: {
    name: "sweep-saved-links",
    schedule: "0 1,7,13,19 * * *",
    everyMs: 6 * HOUR_MS,
  },
  sweepOrphanedObjects: {
    name: "sweep-orphaned-objects",
    schedule: "0 1 * * 1",
    everyMs: 7 * DAY_MS,
  },
  // Uploads left pending in R2; the one task that runs without the backend.
  sweepStalePendingUploads: {
    name: "sweep-stale-pending-uploads",
    schedule: "0 1 * * 1",
    everyMs: 7 * DAY_MS,
  },
  reconcileWorkflows: {
    name: "reconcile-workflows",
    schedule: "45 * * * *",
    everyMs: HOUR_MS,
  },
} as const satisfies Record<
  string,
  {
    everyMs: number;
    name: string;
    schedule: string;
  }
>;

export type CronTask = keyof typeof CRONS;
