import type { Doc } from "@teak/api/appApi/model";
import { Effect, Schema } from "effect";
import { readOwnCard } from "../cards/reads";
import { type AppReads, appRead, DocumentId, ReadError } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { importJobItems, importJobs, linkPasteJobs } from "../vault/schema";
import { vaultDocument, vaultDocuments, vaultRows } from "../vault/vaultSql";
import { readLatestExport } from "./exports";

type ImportJobDoc = Doc<"importJobs">;
type ImportItemDoc = Doc<"importJobItems">;
type LinkPasteDoc = Doc<"linkPasteJobs">;

const IMPORT_FAILURE_SAMPLE_LIMIT = 25;

const unauthenticated = () =>
  new ReadError({
    code: "UNAUTHENTICATED",
    message: "User must be authenticated",
  });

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

const importFailureSamples = Effect.fnUntraced(function* (
  ctx: ReadContext,
  jobId: string
) {
  if (!ctx.teakUserId) {
    return yield* Effect.fail(unauthenticated());
  }
  const job = yield* vaultDocument<ImportJobDoc>(
    ctx.vault,
    importJobs,
    ctx.vault.sql`WHERE id = ${jobId} LIMIT 1`
  );
  if (!job) {
    return yield* Effect.die(new Error("Import job not found"));
  }
  const items = yield* vaultDocuments<ImportItemDoc>(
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
});

const linkCheck = Effect.fnUntraced(function* (
  ctx: ReadContext,
  cardId: string
) {
  if (!(yield* readOwnCard(ctx, cardId))) {
    return null;
  }
  const rows = yield* vaultRows<{
    outcome: string | null;
    checkedAt: number | null;
  }>(
    ctx.vault.sql<{
      outcome: string | null;
      checkedAt: number | null;
    }>`SELECT outcome, checked_at AS "checkedAt" FROM link_checks WHERE card_id = ${cardId} LIMIT 2`
  );
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  const [row] = rows;
  return row?.outcome === "dead" && row.checkedAt !== null
    ? { checkedAt: row.checkedAt, outcome: "dead" as const }
    : null;
});

const linkPaste = Effect.fnUntraced(function* (
  ctx: ReadContext,
  jobId: string
) {
  const job = yield* vaultDocument<LinkPasteDoc>(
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
});

export const JOBS_READS: AppReads = {
  "dataExport:getLatestExport": appRead(
    Schema.Struct({}),
    Effect.fnUntraced(function* (ctx) {
      return ctx.teakUserId ? yield* readLatestExport(ctx) : null;
    })
  ),

  "dataImport:getLatestImport": appRead(
    Schema.Struct({}),
    Effect.fnUntraced(function* (ctx) {
      if (!ctx.teakUserId) {
        return null;
      }
      const job = yield* vaultDocument<ImportJobDoc>(
        ctx.vault,
        importJobs,
        ctx.vault
          .sql`ORDER BY created_at DESC, creation_time DESC, id DESC LIMIT 1`
      );
      return job ? importSummary(job) : null;
    })
  ),

  "dataImport:getImportFailureSamples": appRead(
    Schema.Struct({ jobId: DocumentId }),
    (ctx, { jobId }) => importFailureSamples(ctx, jobId)
  ),

  "card/linkCheck:getLinkCheck": appRead(
    Schema.Struct({ cardId: DocumentId }),
    Effect.fnUntraced(function* (ctx, { cardId }) {
      return ctx.teakUserId ? yield* linkCheck(ctx, cardId) : null;
    })
  ),

  "card/pasteLinks:getLinkPaste": appRead(
    Schema.Struct({ jobId: DocumentId }),
    Effect.fnUntraced(function* (ctx, { jobId }) {
      return ctx.teakUserId ? yield* linkPaste(ctx, jobId) : null;
    })
  ),
};
