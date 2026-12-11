import { SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { Effect } from "effect";
import { causeMessage } from "../background/causeMessage";
import {
  type ExportSummary,
  exportDownloadUrl,
  readLatestExport,
} from "../jobs/exports";
import type { ReadContext } from "../reads/context";
import { appBackedRead, pageAnswer, pageArgs } from "../reads/v1/appBacked";
import { type V1Reads, v1Json } from "../reads/v1/envelope";
import { vaultSetupStartedAt } from "../vault/setup";
import {
  appBaseUrl,
  cardAllowance,
  ownerRow,
  readAccountLocale,
} from "./profile";

// `/v1/me` and `/v1/exports/latest`, as `publicApi/http/me.ts` and
// `publicApi/http/exports.ts` answer them.

const failure = (message: string) =>
  v1Json(500, { code: "INTERNAL_ERROR", error: message });

/** `profileForUser` with usage. */
const profileFor = Effect.fn("v1.profileFor")(function* (
  ctx: ReadContext,
  teakUserId: string
) {
  const owner = yield* ownerRow(ctx, teakUserId);
  if (
    !owner ||
    owner.deletedAt !== undefined ||
    !owner.workosUserId ||
    !owner.emailVerified
  ) {
    return null;
  }
  const allowance = yield* cardAllowance(ctx, teakUserId);
  return {
    id: teakUserId,
    email: owner.email,
    ...(owner.name ? { name: owner.name } : {}),
    cardCount: allowance.cardCount,
    cardLimit: allowance.cardLimit,
    canCreateCard: allowance.canCreateCard,
    plan: allowance.hasPremium ? ("pro" as const) : ("free" as const),
    locale: readAccountLocale(ctx),
    setupStartedAt: vaultSetupStartedAt(ctx.vault),
  };
});

/** A failure logged, answered as a 500 with `message`. */
const loggedFailure =
  (log: string, message: string) =>
  <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        Effect.as(
          Effect.logError(log, { error: causeMessage(cause) }),
          failure(message)
        )
      )
    );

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
    input: (call) => pageArgs("listConnections", call.query),
    output: pageAnswer,
  }),

  getBilling: Effect.fn("v1.getBilling")(function* (ctx, call) {
    const enabled = yield* appBackedRead("billing:getBillingStatus")(ctx, call);
    const subscription = yield* appBackedRead("billing:getSubscriptionStatus")(
      ctx,
      call
    );
    return v1Json(200, {
      enabled: (enabled.body as { enabled: boolean }).enabled,
      subscription: subscription.body,
    });
  }),

  getEmailSaving: appBackedRead("inbound/settings:getMine", {
    output: (settings) =>
      settings
        ? v1Json(200, settings)
        : v1Json(404, { code: "NOT_FOUND", error: "No account" }),
  }),

  getMe: (ctx, call) =>
    Effect.gen(function* () {
      const { teakUserId } = ctx;
      const profile = teakUserId ? yield* profileFor(ctx, teakUserId) : null;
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
    }).pipe(
      loggedFailure(
        "[publicApi] user profile unavailable",
        "Failed to load user profile"
      )
    ),

  getLatestExport: (ctx) =>
    Effect.gen(function* () {
      const latest = readLatestExport(ctx);
      const job = latest.job;
      const downloadUrl = job?.downloadAvailable
        ? yield* Effect.tryPromise({
            try: () => exportDownloadUrl(ctx, job.id),
            catch: (error) => error,
          })
        : null;
      return v1Json(200, {
        job: job ? serializeExport(job, downloadUrl) : null,
        canStartNew: latest.canStartNew,
        nextAvailableAt:
          latest.quotaResetMs > 0 ? ctx.now + latest.quotaResetMs : null,
      });
    }).pipe(
      loggedFailure(
        "[publicApi] latest export unavailable",
        "Failed to load export"
      )
    ),
};
