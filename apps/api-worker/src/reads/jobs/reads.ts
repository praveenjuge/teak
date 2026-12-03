import type { Doc } from "@teak/convex/_generated/dataModel";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  importJobItems,
  importJobs,
  linkChecks,
  linkPasteJobs,
} from "../../vault/schema";
import { type AppReads, appRead, convexId, ReadError } from "../appApi";
import { readOwnCard } from "../cards/reads";
import type { ReadContext } from "../context";
import { documentFrom, documentsFrom } from "../documents";
import { readLatestExport } from "./exports";

// Work that runs in the background: the latest export (`dataExport.ts`)
// and import (`dataImport.ts`), a link's dead-link check
// (`card/linkCheck.ts`) and a paste of links (`card/pasteLinks.ts`).

type ImportJobDoc = Doc<"importJobs">;
type ImportItemDoc = Doc<"importJobItems">;
type LinkPasteDoc = Doc<"linkPasteJobs">;

/** `IMPORT_FAILURE_SAMPLE_LIMIT`. */
const IMPORT_FAILURE_SAMPLE_LIMIT = 25;

/** `UNAUTHENTICATED_ERROR`, from `requireSessionUser`. */
const unauthenticated = () =>
  new ReadError({
    code: "UNAUTHENTICATED",
    message: "User must be authenticated",
  });

/** `summarize` in `dataImport.ts`. */
const importSummary = (job: ImportJobDoc) => ({
  id: job._id,
  mode: job.mode,
  status: job.status,
  phase: job.phase,
  fileName: job.fileName,
  fileSize: job.fileSize,
  fileLastModified: job.fileLastModified,
  parsedCount: job.parsedCount,
  processedCount: job.processedCount,
  createdCount: job.createdCount,
  skippedCount: job.skippedCount,
  failedCount: job.failedCount,
  ...(job.failureClass === undefined ? {} : { failureClass: job.failureClass }),
  reportAvailable: Boolean(job.reportKey),
  createdAt: job.createdAt,
  updatedAt: job.updatedAt,
  ...(job.completedAt === undefined ? {} : { completedAt: job.completedAt }),
});

const importFailureSamples = (ctx: ReadContext, jobId: string) => {
  if (!ctx.teakUserId) {
    throw unauthenticated();
  }
  const job = documentFrom<ImportJobDoc>(
    importJobs,
    ctx.vault
      .select()
      .from(importJobs)
      .where(eq(importJobs.id, jobId))
      .limit(1)
      .values()
  );
  if (!job || job.userId !== ctx.teakUserId) {
    throw new Error("Import job not found");
  }
  const items = documentsFrom<ImportItemDoc>(
    importJobItems,
    ctx.vault
      .select()
      .from(importJobItems)
      .where(
        and(
          eq(importJobItems.jobId, jobId),
          eq(importJobItems.status, "failed")
        )
      )
      .orderBy(
        asc(importJobItems.sourceIndex),
        asc(importJobItems.creationTime),
        asc(importJobItems.id)
      )
      .limit(IMPORT_FAILURE_SAMPLE_LIMIT)
      .values()
  );
  return items.map((item) => ({
    sourceIndex: item.sourceIndex,
    item: item.content || item.fileName || `Item ${item.sourceIndex + 1}`,
    reason: item.failureReason ?? "Import failed",
  }));
};

/** `getLinkCheck`: a dead link's last check, or null. */
const linkCheck = (ctx: ReadContext, cardId: string) => {
  if (!readOwnCard(ctx, cardId)) {
    return null;
  }
  const rows = ctx.vault
    .select({ outcome: linkChecks.outcome, checkedAt: linkChecks.checkedAt })
    .from(linkChecks)
    .where(eq(linkChecks.cardId, cardId))
    .limit(2)
    .all();
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  const [row] = rows;
  return row?.outcome === "dead" && row.checkedAt !== null
    ? { checkedAt: row.checkedAt, outcome: "dead" as const }
    : null;
};

const linkPaste = (ctx: ReadContext, jobId: string) => {
  const job = documentFrom<LinkPasteDoc>(
    linkPasteJobs,
    ctx.vault
      .select()
      .from(linkPasteJobs)
      .where(eq(linkPasteJobs.id, jobId))
      .limit(1)
      .values()
  );
  if (!job || job.userId !== ctx.teakUserId) {
    return null;
  }
  return {
    status: job.status,
    total: job.total,
    processed: job.nextIndex,
    created: job.created,
    resaved: job.resaved,
    failed: job.failed,
    omittedOverLimit: job.omittedOverLimit,
    omittedRepeats: job.omittedRepeats,
  };
};

export const JOBS_READS: AppReads = {
  "dataExport:getLatestExport": appRead(z.strictObject({}), (ctx) =>
    ctx.teakUserId ? readLatestExport(ctx) : null
  ),

  "dataImport:getLatestImport": appRead(z.strictObject({}), (ctx) => {
    if (!ctx.teakUserId) {
      return null;
    }
    const job = documentFrom<ImportJobDoc>(
      importJobs,
      ctx.vault
        .select()
        .from(importJobs)
        .orderBy(
          desc(importJobs.createdAt),
          desc(importJobs.creationTime),
          desc(importJobs.id)
        )
        .limit(1)
        .values()
    );
    return job ? importSummary(job) : null;
  }),

  "dataImport:getImportFailureSamples": appRead(
    z.strictObject({ jobId: convexId() }),
    (ctx, { jobId }) => importFailureSamples(ctx, jobId)
  ),

  "card/linkCheck:getLinkCheck": appRead(
    z.strictObject({ cardId: convexId() }),
    (ctx, { cardId }) => (ctx.teakUserId ? linkCheck(ctx, cardId) : null)
  ),

  "card/pasteLinks:getLinkPaste": appRead(
    z.strictObject({ jobId: convexId() }),
    (ctx, { jobId }) => (ctx.teakUserId ? linkPaste(ctx, jobId) : null)
  ),
};
