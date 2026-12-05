import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  CARD_ERROR_CODES,
  LINK_PASTE_ACTIVE_CODE,
  LINK_PASTE_LIMIT,
  LINK_PASTE_MAX_INPUT,
} from "@teak/convex/shared/constants";
import {
  sanitizeExternalUrl,
  UnsafeUrlError,
} from "@teak/convex/shared/utils/safeUrl";
import { urlKey } from "@teak/convex/shared/utils/urlKey";
import { and, asc, eq, inArray, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";
import { ReadError } from "../../reads/appApi";
import { linkPasteJobs } from "../../vault/schema";
import { type AppWrites, appWrite } from "../../writes/appWrite";
import { createCardForUser } from "../../writes/cards/createCard";
import { errorCode, refuse, type WriteContext } from "../../writes/context";
import { queueBackendEvent } from "../../writes/outbox";
import type { VaultTasks } from "../../writes/taskTypes";

// Pasted links, saved one by one (`card/pasteLinks.ts`): the paste starts a
// job that saves ten links per write, then continues as a vault task (each a
// write of its own, as Convex runs each batch as its own scheduled
// mutation), waiting out the card rate limit and retrying a link that failed
// for no stated reason. The job's progress is what `getLinkPaste` reads.

type LinkPasteDoc = Doc<"linkPasteJobs">;

export const LINK_PASTE_BATCH = 10;
export const LINK_PASTE_RETRY_DELAYS_MS = [5000, 30_000, 120_000] as const;
export const LINK_PASTE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const SWEEP_PAGE = 200;

/** The vault task that saves a job's next batch (`processLinkPaste`). */
export const LINK_PASTE_TASK = "links.processLinkPaste";

const FINISHED_STATUSES = ["done", "stopped_at_limit", "failed"] as const;

const PERMANENT_ERROR_CODES = new Set<string>([
  "INVALID_INPUT",
  "INVALID_STORAGE_KEY",
  CARD_ERROR_CODES.CONTENT_TOO_LARGE,
  CARD_ERROR_CODES.INVALID_UTF8,
]);

export interface NormalizedLinkPaste {
  omittedOverLimit: number;
  omittedRepeats: number;
  omittedUnsafe: number;
  urls: string[];
}

/** `normalizePastedUrls`: safe links, each once, up to the limit. */
export const normalizePastedUrls = (lines: string[]): NormalizedLinkPaste => {
  const seen = new Set<string>();
  const kept: string[] = [];
  let omittedRepeats = 0;
  let omittedUnsafe = 0;
  for (const line of lines) {
    if (!line.trim()) {
      continue;
    }
    const url = sanitizeExternalUrl(line);
    if (!url) {
      omittedUnsafe += 1;
      continue;
    }
    const key = urlKey(url) ?? url;
    if (seen.has(key)) {
      omittedRepeats += 1;
      continue;
    }
    seen.add(key);
    kept.push(url);
  }
  return {
    urls: kept.slice(0, LINK_PASTE_LIMIT),
    omittedOverLimit: Math.max(0, kept.length - LINK_PASTE_LIMIT),
    omittedRepeats,
    omittedUnsafe,
  };
};

/** The `retryAt` a refusal carries, if any. */
const retryAtOf = (error: unknown): number | undefined => {
  if (!(error instanceof ReadError)) {
    return;
  }
  const data = error.data as { retryAt?: unknown } | null;
  return data && typeof data === "object" && typeof data.retryAt === "number"
    ? data.retryAt
    : undefined;
};

type JobProgress = Pick<
  LinkPasteDoc,
  "attempts" | "created" | "failed" | "nextIndex" | "resaved" | "status"
>;

const finish = (
  ctx: WriteContext,
  job: LinkPasteDoc,
  progress: JobProgress
) => {
  ctx.docs.patch(linkPasteJobs, job._id, {
    ...progress,
    updatedAt: ctx.now,
    finishedAt: ctx.now,
  });
  if (progress.status === "done" || progress.status === "stopped_at_limit") {
    queueBackendEvent(ctx, "link_paste_saved", job.userId, {
      count: job.total,
      created: progress.created,
      resaved: progress.resaved,
      stopped_at_limit: progress.status === "stopped_at_limit",
    });
  }
  if (progress.status === "stopped_at_limit") {
    queueBackendEvent(ctx, "card_limit_reached", job.userId, {
      source: "paste",
    });
  }
};

/**
 * `runLinkPasteBatch`: saves up to ten of the job's links, each in a
 * savepoint so a refused save leaves nothing behind while the batch goes on,
 * then finishes the job or queues its next batch.
 */
export const runLinkPasteBatch = (ctx: WriteContext, jobId: string): void => {
  const job = ctx.docs.get<LinkPasteDoc>(linkPasteJobs, jobId);
  if (job?.status !== "running") {
    return;
  }
  const progress: JobProgress = {
    attempts: job.attempts,
    created: job.created,
    failed: job.failed,
    nextIndex: job.nextIndex,
    resaved: job.resaved,
    status: "running",
  };
  const next = () => {
    progress.nextIndex += 1;
    progress.attempts = 0;
  };
  let resumeAt: number | undefined;
  let saved = 0;
  while (saved < LINK_PASTE_BATCH && progress.nextIndex < job.urls.length) {
    const url = job.urls[progress.nextIndex] as string;
    try {
      const { outcome } = ctx.savepoint(() =>
        createCardForUser(ctx, { content: url, url }, { source: "web" })
      );
      progress[outcome === "resaved" ? "resaved" : "created"] += 1;
      saved += 1;
      next();
    } catch (error) {
      const code = errorCode(error) ?? undefined;
      const now = ctx.now;
      if (code === CARD_ERROR_CODES.RATE_LIMITED) {
        resumeAt = Math.max(now, retryAtOf(error) ?? now + 1000);
        break;
      }
      if (code === CARD_ERROR_CODES.CARD_LIMIT_REACHED) {
        progress.status = "stopped_at_limit";
        break;
      }
      if (code === "ACCOUNT_DELETION_IN_PROGRESS") {
        progress.status = "failed";
        break;
      }
      if (
        error instanceof UnsafeUrlError ||
        (code !== undefined && PERMANENT_ERROR_CODES.has(code))
      ) {
        progress.failed += 1;
        next();
        continue;
      }
      if (progress.attempts >= LINK_PASTE_RETRY_DELAYS_MS.length) {
        console.error("[pasteLinks] gave up on a link", error);
        progress.failed += 1;
        next();
        continue;
      }
      resumeAt =
        now + (LINK_PASTE_RETRY_DELAYS_MS[progress.attempts] as number);
      progress.attempts += 1;
      break;
    }
  }

  if (progress.status === "running" && progress.nextIndex >= job.urls.length) {
    progress.status = "done";
  }
  if (progress.status !== "running") {
    finish(ctx, job, progress);
    return;
  }
  ctx.docs.patch(linkPasteJobs, job._id, { ...progress, updatedAt: ctx.now });
  ctx.later(resumeAt === undefined ? 0 : resumeAt - ctx.now, LINK_PASTE_TASK, {
    jobId,
  });
};

/** `startLinkPaste`: records the paste and saves its first batch. */
export const startLinkPaste = (
  ctx: WriteContext,
  urls: string[]
): { jobId: string } => {
  if (urls.length > LINK_PASTE_MAX_INPUT) {
    throw refuse(
      "INVALID_INPUT",
      `Paste at most ${LINK_PASTE_MAX_INPUT} lines at a time`
    );
  }
  const [running] = ctx.vault
    .select({ id: linkPasteJobs.id })
    .from(linkPasteJobs)
    .where(eq(linkPasteJobs.status, "running"))
    .limit(1)
    .all();
  if (running) {
    throw refuse(
      LINK_PASTE_ACTIVE_CODE,
      "Your last pasted links are still being saved"
    );
  }
  const normalized = normalizePastedUrls(urls);
  const jobId = ctx.docs.insert(linkPasteJobs, {
    userId: ctx.teakUserId,
    urls: normalized.urls,
    total: normalized.urls.length,
    omittedOverLimit: normalized.omittedOverLimit,
    omittedRepeats: normalized.omittedRepeats,
    omittedUnsafe: normalized.omittedUnsafe,
    nextIndex: 0,
    created: 0,
    resaved: 0,
    failed: normalized.omittedUnsafe,
    attempts: 0,
    status: "running",
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  runLinkPasteBatch(ctx, jobId);
  return { jobId };
};

/**
 * `sweepFinishedLinkPastes`, for one vault: deletes up to a page of each
 * finished status a week after it finished. `more` says a page filled, so
 * the sweep should run again (Convex reschedules itself).
 */
export const sweepFinishedLinkPastes = (
  ctx: WriteContext
): { deleted: number; more: boolean } => {
  const cutoff = ctx.now - LINK_PASTE_RETENTION_MS;
  let deleted = 0;
  let more = false;
  for (const status of FINISHED_STATUSES) {
    const page = ctx.vault
      .select({ id: linkPasteJobs.id })
      .from(linkPasteJobs)
      .where(
        and(
          eq(linkPasteJobs.status, status),
          // Convex's index range puts a missing `finishedAt` below any time.
          or(
            isNull(linkPasteJobs.finishedAt),
            lt(linkPasteJobs.finishedAt, cutoff)
          )
        )
      )
      .orderBy(asc(linkPasteJobs.finishedAt), asc(linkPasteJobs.creationTime))
      .limit(SWEEP_PAGE)
      .all();
    if (page.length > 0) {
      ctx.vault
        .delete(linkPasteJobs)
        .where(
          inArray(
            linkPasteJobs.id,
            page.map((row) => row.id)
          )
        )
        .run();
    }
    deleted += page.length;
    more ||= page.length === SWEEP_PAGE;
  }
  return { deleted, more };
};

export const LINK_PASTE_APP_WRITES: AppWrites = {
  "card/pasteLinks:startLinkPaste": appWrite(
    z.strictObject({ urls: z.array(z.string()) }),
    (ctx, { urls }) => startLinkPaste(ctx, urls)
  ),
};

/** The paste's next batch, once due (`processLinkPaste`). */
export const LINK_TASKS: VaultTasks = {
  [LINK_PASTE_TASK]: (ctx, { jobId }: { jobId: string }) => {
    runLinkPasteBatch(ctx, jobId);
  },
};
