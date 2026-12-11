import type { Doc } from "@teak/api/appApi/model";
import { Schema } from "effect";
import { readOwnCard } from "../cards/reads";
import { type AppReads, appRead, DocumentId, ReadError } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { importJobItems, importJobs, linkPasteJobs } from "../vault/schema";
import { vaultDocument, vaultDocuments, vaultRows } from "../vault/vaultSql";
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
  const job = vaultDocument<ImportJobDoc>(
    ctx.vault,
    importJobs,
    ctx.vault.sql`WHERE id = ${jobId} LIMIT 1`
  );
  if (!job) {
    throw new Error("Import job not found");
  }
  const items = vaultDocuments<ImportItemDoc>(
    ctx.vault,
    importJobItems,
    ctx.vault
      .sql`WHERE job_id = ${jobId} AND status = ${"failed"} ORDER BY source_index, creation_time, id LIMIT ${IMPORT_FAILURE_SAMPLE_LIMIT}`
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
  const rows = vaultRows<{ outcome: string | null; checkedAt: number | null }>(
    ctx.vault.sql<{
      outcome: string | null;
      checkedAt: number | null;
    }>`SELECT outcome, checked_at AS "checkedAt" FROM link_checks WHERE card_id = ${cardId} LIMIT 2`
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  const [row] = rows;
  return row?.outcome === "dead" && row.checkedAt !== null
    ? { checkedAt: row.checkedAt, outcome: "dead" as const }
    : null;
};

const linkPaste = (ctx: ReadContext, jobId: string) => {
  const job = vaultDocument<LinkPasteDoc>(
    ctx.vault,
    linkPasteJobs,
    ctx.vault.sql`WHERE id = ${jobId} LIMIT 1`
  );
  if (!job) {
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
  "dataExport:getLatestExport": appRead(Schema.Struct({}), (ctx) =>
    ctx.teakUserId ? readLatestExport(ctx) : null
  ),

  "dataImport:getLatestImport": appRead(Schema.Struct({}), (ctx) => {
    if (!ctx.teakUserId) {
      return null;
    }
    const job = vaultDocument<ImportJobDoc>(
      ctx.vault,
      importJobs,
      ctx.vault
        .sql`ORDER BY created_at DESC, creation_time DESC, id DESC LIMIT 1`
    );
    return job ? importSummary(job) : null;
  }),

  "dataImport:getImportFailureSamples": appRead(
    Schema.Struct({ jobId: DocumentId }),
    (ctx, { jobId }) => importFailureSamples(ctx, jobId)
  ),

  "card/linkCheck:getLinkCheck": appRead(
    Schema.Struct({ cardId: DocumentId }),
    (ctx, { cardId }) => (ctx.teakUserId ? linkCheck(ctx, cardId) : null)
  ),

  "card/pasteLinks:getLinkPaste": appRead(
    Schema.Struct({ jobId: DocumentId }),
    (ctx, { jobId }) => (ctx.teakUserId ? linkPaste(ctx, jobId) : null)
  ),
};
