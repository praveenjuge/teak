import {
  buildFileSigningPayload,
  filesExportKeyRoot,
  filesUserKeyRoot,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import type { Doc } from "@teak/shared/model";
import { desc, eq } from "drizzle-orm";
import { Effect } from "effect";
import { hmacSha256Hex } from "../../protocol";
import { readSecret, readText, settings } from "../../services/config";
import { runRejectingAsThrown } from "../background/causeMessage";
import type { ReadContext } from "../reads/context";
import { documentsFrom } from "../reads/documents";
import { exportJobs } from "../vault/schema";

// The latest data export and whether another may start, as `dataExport.ts`
// answers it, and its download link (`readExportDownloadUrl`).

type ExportJobDoc = Doc<"exportJobs">;
type VaultReader = Pick<ReadContext, "vault">;

/** `RECENT_JOBS_SCAN`. */
const RECENT_JOBS_SCAN = 50;
/** `EXPORT_QUOTA_WINDOW_MS`: one export a week. */
export const EXPORT_QUOTA_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** `DOWNLOAD_URL_TTL_SECONDS`. */
export const DOWNLOAD_URL_TTL_SECONDS = 15 * 60;
export const ACTIVE_EXPORT_STATUSES: readonly string[] = ["pending", "running"];

const isExpired = (expiresAt: number | undefined, now: number) =>
  expiresAt !== undefined && now >= expiresAt;

/** `summarizeJob`, without the fields a job doesn't have. */
export const summarizeJob = (job: ExportJobDoc, now: number) => {
  const summary = {
    id: job._id,
    status: job.status,
    cardCount: job.cardCount,
    filesIncluded: job.filesIncluded,
    filesOmitted: job.filesOmitted,
    artifactBytes: job.artifactBytes,
    processedCount: job.processedCount,
    stage: job.stage,
    failureClass: job.failureClass,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    completedAt: job.completedAt,
    expiresAt: job.expiresAt,
    downloadAvailable:
      job.status === "ready" &&
      Boolean(job.artifactKey) &&
      !isExpired(job.expiresAt, now),
  };
  return Object.fromEntries(
    Object.entries(summary).filter(([, value]) => value !== undefined)
  ) as typeof summary;
};

export type ExportSummary = ReturnType<typeof summarizeJob>;

export const newestJobs = (ctx: VaultReader, status?: string) =>
  documentsFrom<ExportJobDoc>(
    exportJobs,
    ctx.vault
      .select()
      .from(exportJobs)
      .where(status ? eq(exportJobs.status, status) : undefined)
      .orderBy(
        desc(exportJobs.createdAt),
        desc(exportJobs.creationTime),
        desc(exportJobs.id)
      )
      .limit(RECENT_JOBS_SCAN)
      .values()
  );

/**
 * `readLastSuccessfulAt`: when the quota was last spent, from the recent
 * jobs and the recent ready ones.
 */
export const lastSuccessfulAt = (ctx: VaultReader, recent: ExportJobDoc[]) => {
  const byStatus = documentsFrom<ExportJobDoc>(
    exportJobs,
    ctx.vault
      .select()
      .from(exportJobs)
      .where(eq(exportJobs.status, "ready"))
      .orderBy(desc(exportJobs.creationTime), desc(exportJobs.id))
      .limit(RECENT_JOBS_SCAN)
      .values()
  );
  let latest: number | undefined;
  for (const job of [...recent, ...byStatus]) {
    if (typeof job.quotaCountedAt === "number") {
      latest =
        latest === undefined
          ? job.quotaCountedAt
          : Math.max(latest, job.quotaCountedAt);
    }
  }
  return latest;
};

/** `readLatestExport`. */
export const readLatestExport = (ctx: Pick<ReadContext, "now" | "vault">) => {
  const { now } = ctx;
  const jobs = newestJobs(ctx);
  const latest = jobs[0];
  const spentAt = lastSuccessfulAt(ctx, jobs);
  const active = jobs.find((job) =>
    ACTIVE_EXPORT_STATUSES.includes(job.status)
  );
  const withinQuota =
    spentAt === undefined || now - spentAt >= EXPORT_QUOTA_WINDOW_MS;
  const remaining =
    spentAt === undefined ? 0 : spentAt + EXPORT_QUOTA_WINDOW_MS - now;
  return {
    job: latest ? summarizeJob(latest, now) : null,
    canStartNew: !active && withinQuota,
    quotaResetMs: Math.max(remaining, 0),
  };
};

/**
 * `readExportDownloadUrl`: a link signed for the advertised 15 minutes, or
 * null once the export can't be downloaded.
 */
export const exportDownloadLink = Effect.fn("jobs.exportDownloadLink")(
  function* (
    ctx: Pick<ReadContext, "env" | "now" | "teakUserId" | "vault">,
    jobId: string
  ) {
    const [job] = documentsFrom<ExportJobDoc>(
      exportJobs,
      ctx.vault
        .select()
        .from(exportJobs)
        .where(eq(exportJobs.id, jobId))
        .limit(1)
        .values()
    );
    if (!job) {
      return yield* Effect.fail(new Error("Export job not found"));
    }
    const key = job.artifactKey;
    if (job.status !== "ready" || !key || isExpired(job.expiresAt, ctx.now)) {
      return null;
    }
    const base = readText(ctx.env, settings.filesBase);
    const secret = readSecret(ctx.env, settings.filesSigningSecret);
    const prefix = parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX);
    if (
      !(
        key.startsWith(filesUserKeyRoot(prefix)) ||
        key.startsWith(filesExportKeyRoot(prefix))
      )
    ) {
      return yield* Effect.fail(new Error("invalid_storage_key_namespace"));
    }
    if (!(base && secret)) {
      return yield* Effect.fail(new Error("files_worker_not_configured"));
    }
    const exp = String(Math.floor(ctx.now / 1000) + DOWNLOAD_URL_TTL_SECONDS);
    const sig = yield* Effect.promise(() =>
      hmacSha256Hex(secret, buildFileSigningPayload({ key, exp }))
    );
    return `${base.replace(/\/+$/, "")}/${key}?${new URLSearchParams({ exp, sig }).toString()}`;
  }
);

/** `exportDownloadLink` as a Promise. */
export const exportDownloadUrl = (
  ...args: Parameters<typeof exportDownloadLink>
): Promise<string | null> => runRejectingAsThrown(exportDownloadLink(...args));
