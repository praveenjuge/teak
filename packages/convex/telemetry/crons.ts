"use node";

import { v } from "convex/values";
import { internal } from "../_generated/api";
import { type ActionCtx, internalAction } from "../_generated/server";
import { CRONS } from "../cronSchedules";
import { listWorkosAuthFailures } from "../workos/authFailures";
import { isWorkosApiConfigured } from "../workos/client";
import {
  captureBackendEvent,
  captureBackendException,
  withBackendTelemetryScope,
} from "./posthog";

// Crons never retry, so every failure is reported, then rethrown for the logs.
export const monitored = async (
  slug: string,
  callback: () => Promise<unknown>
): Promise<null> => {
  try {
    await callback();
  } catch (error) {
    await captureBackendException(error, {
      properties: { cron: slug, stage: "cron" },
    });
    throw error;
  }
  return null;
};

export const workflowDispatchWatchdog = internalAction({
  args: {},
  returns: v.null(),
  handler: (ctx: ActionCtx): Promise<null> =>
    monitored(CRONS.workflowDispatchWatchdog.name, async () => {
      const health = await ctx.runQuery(
        internal.workflowDispatch.dispatchHealth,
        {}
      );
      if (health.stalledPending > 0) {
        await ctx.scheduler.runAfter(0, internal.workflowDispatch.flush, {});
      }
      if (health.stalledPending > 0 || health.unreconciledSent > 0) {
        await captureBackendException(new Error("workflow_dispatch_stalled"), {
          properties: {
            cron: CRONS.workflowDispatchWatchdog.name,
            oldest_due_at: health.oldestDueAt,
            oldest_sent_at: health.oldestSentAt,
            stalled_pending: health.stalledPending,
            unreconciled_sent: health.unreconciledSent,
          },
        });
      }
    }),
});

// Each run reads the previous whole hour, so every failure is sent once
// while the cron keeps its schedule. Deployments without a WorkOS API key
// (local and self-hosted ones that don't use it) skip it.
export const workosAuthFailures = internalAction({
  args: {},
  returns: v.null(),
  handler: (): Promise<null> =>
    monitored(CRONS.workosAuthFailures.name, async () => {
      if (!isWorkosApiConfigured()) {
        return;
      }
      const { everyMs } = CRONS.workosAuthFailures;
      const end = new Date(Math.floor(Date.now() / everyMs) * everyMs);
      const start = new Date(end.getTime() - everyMs);
      const failures = await listWorkosAuthFailures(start, end);
      await withBackendTelemetryScope({}, async () => {
        for (const failure of failures) {
          await captureBackendEvent(
            "auth_failed",
            undefined,
            {
              error_code: failure.errorCode,
              error_message: failure.errorMessage,
              method: failure.method,
              os: failure.os,
              workos_event_id: failure.eventId,
            },
            { timestamp: failure.createdAt }
          );
        }
      });
    }),
});
