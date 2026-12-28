import { Effect } from "effect";
import { queueObjectDeletions } from "../../queues/objectDeletions";
import { type OpDeps } from "../deps";
import { call } from "../step";
import { importReportKey, importStagedPartKeys } from "./importFiles";
import type { importBatches } from "./importBatches";
import { type ImportRun } from "./importRun";

const REPORT_PAGE_SIZE = 200;

const reportLabel = (text: string) =>
  text.length > 1024 ? `${text.slice(0, 1024)}…` : text;

/**
 * Clears the run's files away, and writes the report of what failed.
 */
export const finalizeImport = (
  run: ImportRun,
  unclaimedStagedFiles: ReturnType<
    typeof importBatches
  >["unclaimedStagedFiles"],
  deleteOps: OpDeps["ops"]
) => {
  const { bucket, ensureOwned, env, imports, jobId, loadJob } = run;

  return Effect.fn(function* () {
    const job = yield* loadJob();
    if (!job) {
      return {} as { reportKey?: string };
    }
    const keys = [
      job.sourceKey,
      ...(yield* unclaimedStagedFiles(job)),
      ...(job.stagedItems
        ? importStagedPartKeys(job.userKeyPrefix, jobId, job.stagedItems)
        : []),
    ];
    yield* queueObjectDeletions(env, keys, deleteOps);
    if (job.failedCount === 0) {
      return {} as { reportKey?: string };
    }
    const lines = [
      "Teak import report",
      `Created: ${job.createdCount}`,
      `Skipped: ${job.skippedCount}`,
      `Failed: ${job.failedCount}`,
      "",
    ];
    let reportCursor: string | null = null;
    do {
      const page: {
        continueCursor: string;
        isDone: boolean;
        page: {
          content?: string;
          failureReason?: string;
          fileName?: string;
          sourceIndex: number;
        }[];
      } = yield* imports.getFailureReportRows({
        cursor: reportCursor,
        jobId,
        limit: REPORT_PAGE_SIZE,
      });
      for (const item of page.page) {
        lines.push(
          `${item.sourceIndex + 1}. ${reportLabel(item.content || item.fileName || "Item")}: ${reportLabel(item.failureReason ?? "Import failed")}`
        );
      }
      reportCursor = page.isDone ? null : page.continueCursor;
    } while (reportCursor);
    const reportKey = importReportKey(job.userKeyPrefix, jobId);
    yield* ensureOwned(job.userId, reportKey);
    yield* call(() =>
      bucket().put(reportKey, lines.join("\n"), {
        httpMetadata: { contentType: "text/plain; charset=utf-8" },
      })
    );
    return { reportKey } as { reportKey?: string };
  });
};
