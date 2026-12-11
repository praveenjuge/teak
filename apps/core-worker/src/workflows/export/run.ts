import { Buffer } from "node:buffer";
import { exportArtifactObjectKeys } from "@teak/shared/export/artifactKey";
import { buildBookmarksHtml } from "@teak/shared/export/bookmarks";
import {
  BOOKMARKS_ENTRY_NAME,
  CARDS_ENTRY_NAME,
  CSV_ENTRY_NAME,
  EXPORT_FAILURE_CLASS,
  type ExportFailureClass,
  MANIFEST_ENTRY_NAME,
  MAX_EXPORT_BYTES,
  MAX_EXPORT_CARDS,
} from "@teak/shared/export/constants";
import { buildCardsCsv } from "@teak/shared/export/csv";
import {
  buildFilePath,
  buildManifest,
  computeExpiry,
  type ExportableCard,
  serializeCard,
} from "@teak/shared/export/serialize";
import {
  FILES_EXPORT_MANIFEST_VERSION,
  type FilesExportManifest,
} from "@teak/shared/files/storage";
import type { Id } from "@teak/shared/model";
import { errorMessage } from "../../errors";
import type { ExportParams, FilesOpOutcome } from "../../protocol";
import { queueObjectDeletions } from "../../queues/objectDeletions";
import { log } from "../../services/logging";
import type { Backend } from "../backend";
import { type OpDeps, resolveOpDeps, settleBackendErrors } from "../deps";
import {
  BACKEND_STEP,
  exponentialStep,
  runReported,
  stepPages,
  type WorkflowRun,
} from "../runtime";
import type { BuildExportResult } from "./archive";

export type ExportOutcome = "canceled" | "failed" | "ready";

const SNAPSHOT_PAGE_SIZE = 200;
const CARDS_PAGE_SIZE = 100;
const PER_CARD_JSON_BYTES = 2 * 1024;

const ARCHIVE_STEP = exponentialStep(3, 30_000, "30 minutes");

interface ArchiveCard {
  card: ExportableCard;
  fileKey?: string;
}

type ArchiveResult =
  | {
      artifactBytes: number;
      artifactKey: string;
      cardCount: number;
      filesIncluded: number;
      filesOmitted: number;
      ok: true;
    }
  | { failureClass: ExportFailureClass; ok: false };

/**
 * One `snapshot page N` step result. The snapshot is the ids, kept here in
 * step state (200 ids are about 7 KB).
 */
interface SnapshotPage {
  addedBytes: number;
  addedCount: number;
  canceled: boolean;
  cardIds: string[];
  cursor: string | null;
  isDone: boolean;
}

const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");

const readArchiveCards = async (
  backend: Backend,
  jobId: Id<"exportJobs">,
  pages: readonly SnapshotPage[]
): Promise<ArchiveCard[]> => {
  const inputs: ArchiveCard[] = [];
  const seen = new Set<string>();
  const add = (cards: readonly ExportableCard[]) => {
    for (const card of cards) {
      if (!seen.has(card._id)) {
        seen.add(card._id);
        inputs.push({ card, fileKey: card.fileKey });
      }
    }
  };
  const cardIds = pages.flatMap((page) => page.cardIds);
  for (let start = 0; start < cardIds.length; start += CARDS_PAGE_SIZE) {
    add(
      await backend.exports().getExportCardsByIds({
        cardIds: cardIds.slice(start, start + CARDS_PAGE_SIZE),
        jobId,
      })
    );
  }
  await readHighlights(backend, jobId, inputs);
  return inputs;
};

const readHighlights = async (
  backend: Backend,
  jobId: Id<"exportJobs">,
  inputs: ArchiveCard[]
) => {
  const highlighted = inputs.filter((input) => input.card.hasHighlights);
  let start = 0;
  while (start < highlighted.length) {
    const batch = highlighted.slice(start, start + CARDS_PAGE_SIZE);
    const result: {
      cards: Array<{
        cardId: string;
        highlights: NonNullable<ExportableCard["highlights"]>;
      }>;
      read: number;
    } = await backend.exports().getExportHighlights({
      cardIds: batch.map((input) => input.card._id as Id<"cards">),
      jobId,
    });
    const byCard = new Map(
      result.cards.map((entry) => [entry.cardId, entry.highlights])
    );
    for (const input of batch.slice(0, result.read)) {
      const highlights = byCard.get(input.card._id);
      if (highlights) {
        input.card = { ...input.card, highlights };
      }
    }
    start += Math.max(1, result.read);
  }
};

export const buildExportManifest = (args: {
  createdAtMs: number;
  expiresAtMs: number;
  folderNames: ReadonlyMap<string, string>;
  inputs: ArchiveCard[];
  omittedCardIds: ReadonlySet<string>;
}): FilesExportManifest => {
  const { createdAtMs, expiresAtMs, folderNames, inputs, omittedCardIds } =
    args;
  const withFiles = inputs.filter((input) => input.fileKey);
  const serializedCards = inputs.map((input) =>
    serializeCard(input.card, {
      folderNames,
      includeFile:
        Boolean(input.fileKey) && !omittedCardIds.has(input.card._id),
    })
  );
  const filesIncluded = serializedCards.filter(
    (card) => card.file !== undefined
  ).length;
  return {
    entries: [
      {
        contentBase64: base64(
          JSON.stringify(
            buildManifest({
              cardCount: serializedCards.length,
              createdAtMs,
              expiresAtMs,
              filesIncluded,
              filesOmitted: withFiles.length - filesIncluded,
            }),
            null,
            2
          )
        ),
        path: MANIFEST_ENTRY_NAME,
      },
      {
        contentBase64: base64(
          JSON.stringify({ cards: serializedCards }, null, 2)
        ),
        path: CARDS_ENTRY_NAME,
      },
      {
        contentBase64: base64(buildBookmarksHtml(serializedCards)),
        path: BOOKMARKS_ENTRY_NAME,
      },
      {
        contentBase64: base64(buildCardsCsv(serializedCards)),
        path: CSV_ENTRY_NAME,
      },
      ...withFiles.map((input) => ({
        path: buildFilePath(input.card._id, input.card.fileMetadata?.fileName),
        storageKey: input.fileKey as string,
      })),
    ],
    maxBytes: MAX_EXPORT_BYTES,
    v: FILES_EXPORT_MANIFEST_VERSION,
  };
};

export const runExport = (
  run: WorkflowRun<ExportParams>,
  deps: OpDeps = {}
): Promise<{ status: ExportOutcome }> => {
  const { backend, ops } = resolveOpDeps(run, deps);
  const { env, instanceId, step } = run;
  const jobId = run.params.jobId as Id<"exportJobs">;
  const { userId } = run.params;
  const pages: SnapshotPage[] = [];
  const takeSnapshotPage = async (
    cursor: string | null
  ): Promise<Omit<SnapshotPage, "canceled">> => {
    const page = await backend.exports().getExportSnapshotPage({
      cursor,
      jobId,
      numItems: SNAPSHOT_PAGE_SIZE,
    });
    return {
      addedBytes: page.addedBytes,
      addedCount: page.cardIds.length,
      cardIds: page.cardIds,
      cursor: page.cursor,
      isDone: page.isDone,
    };
  };

  // Set once the run reaches "build archive": from then on a failed or
  // canceled job may have left its ZIP (up to 5 GB), checkpoint and result
  // in R2, and nothing else ever deletes a job's artifact unless it is ready.
  let archiveStarted: string | undefined;
  const fail = (failureClass: ExportFailureClass) =>
    step.do(`fail export (${failureClass})`, BACKEND_STEP, () =>
      settleBackendErrors(async () => {
        await backend.exports().failExport({
          failureClass,
          jobId,
        });
        if (archiveStarted) {
          await queueObjectDeletions(
            env,
            exportArtifactObjectKeys(archiveStarted),
            ops
          );
        }
        return null;
      })
    );

  const ensureOwned = async (key: string) => {
    if (
      !(await backend.exports().registerObject({
        exportJobId: jobId,
        key,
        userId,
      }))
    ) {
      throw new Error("account_storage_write_denied");
    }
  };

  const buildArchive = async (
    artifactKey: string,
    createdAtMs: number
  ): Promise<ArchiveResult> => {
    await backend.exports().recordExportProgress({
      jobId,
      stage: "archiving",
    });
    if (await backend.exports().isCancelRequested({ jobId })) {
      return { failureClass: EXPORT_FAILURE_CLASS.CANCELED, ok: false };
    }
    const inputs = await readArchiveCards(backend, jobId, pages);
    const folders: Array<{ id: string; name: string }> = await backend
      .exports()
      .getExportFolderNames({ jobId });
    const folderNames = new Map(
      folders.map((folder) => [folder.id, folder.name] as const)
    );
    const manifestKey = `${artifactKey}.manifest.json`;
    for (const key of [
      artifactKey,
      `${artifactKey}.checkpoint.json`,
      `${artifactKey}.result.json`,
      manifestKey,
    ]) {
      await ensureOwned(key);
    }
    const expiresAtMs = computeExpiry(createdAtMs);
    const fileName = `teak-export-${new Date(createdAtMs).toISOString().slice(0, 10)}.zip`;
    const cardIdByPath = new Map(
      inputs
        .filter((input) => input.fileKey)
        .map((input) => [
          buildFilePath(input.card._id, input.card.fileMetadata?.fileName),
          input.card._id,
        ])
    );
    const archiveWithout = async (
      omittedCardIds: ReadonlySet<string>
    ): Promise<FilesOpOutcome<BuildExportResult>> => {
      await env.BUCKET.put(
        manifestKey,
        JSON.stringify(
          buildExportManifest({
            createdAtMs,
            expiresAtMs,
            folderNames,
            inputs,
            omittedCardIds,
          })
        ),
        { httpMetadata: { contentType: "application/json" } }
      );
      try {
        return await ops({
          op: "build-export",
          params: { artifactKey, fileName, manifestKey },
        });
      } finally {
        await Promise.resolve(env.BUCKET.delete(manifestKey)).catch(
          () => undefined
        );
      }
    };
    let outcome = await archiveWithout(new Set());
    if (outcome.kind === "ok" && outcome.data.omittedPaths.length > 0) {
      const missingFileCardIds = new Set(
        outcome.data.omittedPaths.flatMap((path) => {
          const cardId = cardIdByPath.get(path);
          return cardId ? [cardId] : [];
        })
      );
      outcome = await archiveWithout(missingFileCardIds);
    }
    if (outcome.kind === "declined") {
      log.warn("[workflows/export] archive declined", {
        code: outcome.code,
        jobId,
      });
      return { failureClass: EXPORT_FAILURE_CLASS.ARCHIVE_FAILED, ok: false };
    }
    const built = outcome.data;
    if (await backend.exports().isCancelRequested({ jobId })) {
      return { failureClass: EXPORT_FAILURE_CLASS.CANCELED, ok: false };
    }
    return {
      artifactBytes: built.artifactBytes,
      artifactKey,
      cardCount: inputs.length,
      filesIncluded: built.filesIncluded,
      filesOmitted: built.filesOmitted,
      ok: true,
    };
  };

  let settled = false;
  const finish = async (
    failureClass: ExportFailureClass
  ): Promise<{ status: ExportOutcome }> => {
    await fail(failureClass);
    settled = true;
    return {
      status:
        failureClass === EXPORT_FAILURE_CLASS.CANCELED ? "canceled" : "failed",
    };
  };

  const body = async (): Promise<{ status: ExportOutcome }> => {
    const running = await step.do("mark running", BACKEND_STEP, () =>
      settleBackendErrors(() =>
        backend.exports().markExportRunning({
          jobId,
          workflowId: instanceId,
        })
      )
    );
    if (running.canceled || !running.artifactKey) {
      return finish(EXPORT_FAILURE_CLASS.CANCELED);
    }
    const { artifactKey } = running;

    let cursor: string | null = null;
    let totalCount = 0;
    let totalBytes = 0;
    for await (const recorded of stepPages<SnapshotPage>(
      step,
      "snapshot page",
      BACKEND_STEP,
      () =>
        settleBackendErrors(async () => {
          const snapshot = await takeSnapshotPage(cursor);
          await backend.exports().recordExportProgress({
            jobId,
            processedCount: totalCount + snapshot.addedCount,
            stage: "snapshotting",
          });
          const canceled =
            !snapshot.isDone &&
            (await backend.exports().isCancelRequested({
              jobId,
            }));
          return { ...snapshot, canceled };
        })
    )) {
      pages.push(recorded);
      totalCount += recorded.addedCount;
      totalBytes += recorded.addedBytes;
      if (
        totalCount > MAX_EXPORT_CARDS ||
        totalBytes + totalCount * PER_CARD_JSON_BYTES > MAX_EXPORT_BYTES
      ) {
        log.warn("[workflows/export] cap exceeded", { jobId });
        return finish(EXPORT_FAILURE_CLASS.CAP_EXCEEDED);
      }
      if (recorded.isDone) {
        break;
      }
      if (recorded.canceled) {
        return finish(EXPORT_FAILURE_CLASS.CANCELED);
      }
      cursor = recorded.cursor;
    }

    // A retried build must write the same manifest, or its checkpoint (keyed
    // by the manifest's ETag) never matches and every attempt starts over.
    const createdAtMs = await step.do("archive clock", BACKEND_STEP, () =>
      Promise.resolve(Date.now())
    );
    let archive: ArchiveResult;
    archiveStarted = artifactKey;
    try {
      archive = await step.do("build archive", ARCHIVE_STEP, () =>
        buildArchive(artifactKey, createdAtMs)
      );
    } catch (error) {
      log.error("[workflows/export] archive failed", {
        error: errorMessage(error),
        jobId,
      });
      archive = {
        failureClass: EXPORT_FAILURE_CLASS.ARCHIVE_FAILED,
        ok: false,
      };
    }
    if (!archive.ok) {
      return finish(archive.failureClass);
    }
    const { ok: _ok, ...completed } = archive;
    await step.do("complete export", BACKEND_STEP, () =>
      settleBackendErrors(async () => {
        await backend.exports().completeExport({
          ...completed,
          jobId,
        });
        return null;
      })
    );
    settled = true;
    return { status: "ready" };
  };

  return runReported(
    run,
    async () => {
      try {
        return await body();
      } catch (error) {
        if (!settled) {
          await fail(EXPORT_FAILURE_CLASS.UNKNOWN).catch((failError) => {
            log.error("[workflows/export] could not fail the job", {
              error: errorMessage(failError),
              jobId,
            });
          });
        }
        throw error;
      }
    },
    backend
  );
};
