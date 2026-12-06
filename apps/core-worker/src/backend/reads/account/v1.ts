import { SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { asc } from "drizzle-orm";
import { vaultSetups } from "../../vault/schema";
import type { ReadContext } from "../context";
import {
  type ExportSummary,
  exportDownloadUrl,
  readLatestExport,
} from "../jobs/exports";
import { appBackedRead, pageAnswer, pageArgs } from "../v1/appBacked";
import { type V1Reads, v1Json } from "../v1/envelope";
import {
  appBaseUrl,
  readAccountLocale,
  readCardAllowance,
  readOwnerRow,
} from "./profile";

// `/v1/me` and `/v1/exports/latest`, as `publicApi/http/me.ts` and
// `publicApi/http/exports.ts` answer them.

const failure = (message: string) =>
  v1Json(500, { code: "INTERNAL_ERROR", error: message });

/** Whether the account's sample cards are still being set up. */
const vaultSetupStartedAt = (ctx: ReadContext): number | null =>
  ctx.vault
    .select({ startedAt: vaultSetups.startedAt })
    .from(vaultSetups)
    .orderBy(asc(vaultSetups.creationTime), asc(vaultSetups.id))
    .limit(1)
    .get()?.startedAt ?? null;

/** `profileForUser` with usage. */
const profileFor = async (ctx: ReadContext, teakUserId: string) => {
  const owner = await readOwnerRow(ctx, teakUserId);
  if (
    !owner ||
    owner.deletedAt !== undefined ||
    !owner.workosUserId ||
    !owner.emailVerified
  ) {
    return null;
  }
  const allowance = await readCardAllowance(ctx, teakUserId);
  return {
    id: teakUserId,
    email: owner.email,
    ...(owner.name ? { name: owner.name } : {}),
    cardCount: allowance.cardCount,
    cardLimit: allowance.cardLimit,
    canCreateCard: allowance.canCreateCard,
    plan: allowance.hasPremium ? ("pro" as const) : ("free" as const),
    locale: readAccountLocale(ctx),
    setupStartedAt: vaultSetupStartedAt(ctx),
  };
};

/** `serializeExport`. */
export const serializeExport = (
  job: ExportSummary,
  downloadUrl: string | null
) => ({
  id: job.id,
  status: job.status,
  stage: job.stage ?? null,
  processedCount: job.processedCount ?? null,
  cardCount: job.cardCount ?? null,
  filesIncluded: job.filesIncluded ?? null,
  filesOmitted: job.filesOmitted ?? null,
  sizeBytes: job.artifactBytes ?? null,
  failureClass: job.failureClass ?? null,
  createdAt: job.createdAt,
  updatedAt: job.updatedAt,
  completedAt: job.completedAt ?? null,
  expiresAt: job.expiresAt ?? null,
  downloadUrl,
});

export const ACCOUNT_V1_READS: V1Reads = {
  listApiKeys: appBackedRead("apiKeys:listUserApiKeys", {
    output: (keys) =>
      v1Json(200, {
        items: (keys as Record<string, unknown>[]).map((key) => ({
          ...key,
          lastUsedAt: key.lastUsedAt ?? null,
        })),
      }),
  }),

  listConnections: appBackedRead("workosConsents:listConnections", {
    input: (call) => pageArgs(call.query),
    output: pageAnswer,
  }),

  getBilling: async (ctx, call) => {
    const enabled = await appBackedRead("billing:getBillingStatus")(ctx, call);
    const subscription = await appBackedRead("billing:getSubscriptionStatus")(
      ctx,
      call
    );
    return v1Json(200, {
      enabled: (enabled.body as { enabled: boolean }).enabled,
      subscription: subscription.body,
    });
  },

  getEmailSaving: appBackedRead("inbound/settings:getMine", {
    output: (settings) =>
      settings
        ? v1Json(200, settings)
        : v1Json(404, { code: "NOT_FOUND", error: "No account" }),
  }),

  getMe: async (ctx, call) => {
    const { teakUserId } = ctx;
    try {
      const profile = teakUserId ? await profileFor(ctx, teakUserId) : null;
      if (!profile) {
        return v1Json(401, {
          code: "UNAUTHORIZED",
          error: "User profile unavailable",
        });
      }
      const settingsUrl = new URL(
        SETTINGS_PATHS.account,
        appBaseUrl(ctx, call.url)
      );
      return v1Json(200, {
        data: { ...profile, settingsUrl: settingsUrl.toString() },
      });
    } catch (error) {
      console.error("[publicApi] user profile unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
      return failure("Failed to load user profile");
    }
  },

  getLatestExport: async (ctx) => {
    try {
      const latest = readLatestExport(ctx);
      const downloadUrl = latest.job?.downloadAvailable
        ? await exportDownloadUrl(ctx, latest.job.id)
        : null;
      return v1Json(200, {
        job: latest.job ? serializeExport(latest.job, downloadUrl) : null,
        canStartNew: latest.canStartNew,
        nextAvailableAt:
          latest.quotaResetMs > 0 ? ctx.now + latest.quotaResetMs : null,
      });
    } catch (error) {
      console.error("[publicApi] latest export unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
      return failure("Failed to load export");
    }
  },
};
