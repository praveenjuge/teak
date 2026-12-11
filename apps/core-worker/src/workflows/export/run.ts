import { Buffer } from "node:buffer";
import type { Id } from "@teak/api/appApi/model";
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
import { Effect } from "effect";
import { failureOf } from "../../boundary/entry";
import { errorMessage } from "../../errors";
import type { ExportParams } from "../../protocol";
import { queueObjectDeletions } from "../../queues/objectDeletions";
import type { Backend } from "../backend";
import { backendCall, type OpDeps, resolveOpDeps } from "../deps";
import {
  BACKEND_STEP,
  exponentialStep,
  runReported,
  type WorkflowRun,
} from "../runtime";
import {
  call,
  causeOf,
  effectful,
  effectSteps,
  StepFailed,
  type WorkflowServices,
} from "../step";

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

const readArchiveCards = Effect.fn(function* (
  backend: Backend,
  jobId: Id<"exportJobs">,
  pages: readonly SnapshotPage[]
) {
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
      yield* call(() =>
        backend.exports().getExportCardsByIds({
          cardIds: cardIds.slice(start, start + CARDS_PAGE_SIZE),
          jobId,
        })
      )
    );
  }
  yield* readHighlights(backend, jobId, inputs);
  return inputs;
});

const readHighlights = Effect.fn(function* (
  backend: Backend,
  jobId: Id<"exportJobs">,
  inputs: ArchiveCard[]
) {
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
    } = yield* call(() =>
      backend.exports().getExportHighlights({
        cardIds: batch.map((input) => input.card._id as Id<"cards">),
        jobId,
      })
    );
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
});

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
): Effect.Effect<{ status: ExportOutcome }, unknown, WorkflowServices> => {
  const { backend, ops } = resolveOpDeps(run, deps);
  const { env, instanceId, step } = run;
  const steps = effectSteps(step);
  const exportsApi = effectful(backend.exports());
  const jobId = run.params.jobId as Id<"exportJobs">;
  const { userId } = run.params;
  const pages: SnapshotPage[] = [];
  const takeSnapshotPage = (cursor: string | null) =>
    backendCall(() =>
      backend.exports().getExportSnapshotPage({
        cursor,
        jobId,
        numItems: SNAPSHOT_PAGE_SIZE,
      })
    ).pipe(
      Effect.map(
        (page): Omit<SnapshotPage, "canceled"> => ({
          addedBytes: page.addedBytes,
          addedCount: page.cardIds.length,
          cardIds: page.cardIds,
          cursor: page.cursor,
          isDone: page.isDone,
        })
      )
    );

  // Set once the run reaches "build archive": from then on a failed or
  // canceled job may have left its ZIP (up to 5 GB), checkpoint and result
  // in R2, and nothing else ever deletes a job's artifact unless it is ready.
  let archiveStarted: string | undefined;
  const fail = (failureClass: ExportFailureClass) =>
    steps.run(`fail export (${failureClass})`, BACKEND_STEP, () =>
      backendCall(async () => {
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

  const ensureOwned = Effect.fn(function* (key: string) {
    if (
      !(yield* exportsApi.registerObject({
        exportJobId: jobId,
        key,
        userId,
      }))
    ) {
      return yield* Effect.fail(
        new StepFailed({ message: "account_storage_write_denied" })
      );
    }
  });

  const buildArchive = Effect.fn(function* (
    artifactKey: string,
    createdAtMs: number
  ) {
    const canceled: ArchiveResult = {
      failureClass: EXPORT_FAILURE_CLASS.CANCELED,
      ok: false,
    };
    yield* exportsApi.recordExportProgress({ jobId, stage: "archiving" });
    if (yield* exportsApi.isCancelRequested({ jobId })) {
      return canceled;
    }
    const inputs = yield* readArchiveCards(backend, jobId, pages);
    const folders: Array<{ id: string; name: string }> =
      yield* exportsApi.getExportFolderNames({ jobId });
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
      yield* ensureOwned(key);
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
    const archiveWithout = (omittedCardIds: ReadonlySet<string>) =>
      call(() =>
        env.BUCKET.put(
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
        )
      ).pipe(
        Effect.andThen(
          call(() =>
            ops({
              op: "build-export",
              params: { artifactKey, fileName, manifestKey },
            })
          ).pipe(
            Effect.ensuring(
              Effect.promise(() =>
                Promise.resolve()
                  .then(() => env.BUCKET.delete(manifestKey))
                  .catch(() => undefined)
              )
            )
          )
        )
      );
    let outcome = yield* archiveWithout(new Set());
    if (outcome.kind === "ok" && outcome.data.omittedPaths.length > 0) {
      const missingFileCardIds = new Set(
        outcome.data.omittedPaths.flatMap((path) => {
          const cardId = cardIdByPath.get(path);
          return cardId ? [cardId] : [];
        })
      );
      outcome = yield* archiveWithout(missingFileCardIds);
    }
    if (outcome.kind === "declined") {
      yield* Effect.logWarning("[workflows/export] archive declined").pipe(
        Effect.annotateLogs({ code: outcome.code, jobId })
      );
      return {
        failureClass: EXPORT_FAILURE_CLASS.ARCHIVE_FAILED,
        ok: false,
      } satisfies ArchiveResult;
    }
    const built = outcome.data;
    if (yield* exportsApi.isCancelRequested({ jobId })) {
      return canceled;
    }
    return {
      artifactBytes: built.artifactBytes,
      artifactKey,
      cardCount: inputs.length,
      filesIncluded: built.filesIncluded,
      filesOmitted: built.filesOmitted,
      ok: true,
    } satisfies ArchiveResult;
  });

  let settled = false;
  const finish = Effect.fn(function* (failureClass: ExportFailureClass) {
    yield* fail(failureClass);
    settled = true;
    return {
      status:
        failureClass === EXPORT_FAILURE_CLASS.CANCELED ? "canceled" : "failed",
    } satisfies { status: ExportOutcome };
  });

  const body = Effect.fn("export")(function* () {
    const running = yield* steps.run("mark running", BACKEND_STEP, () =>
      backendCall(() =>
        backend.exports().markExportRunning({
          jobId,
          workflowId: instanceId,
        })
      )
    );
    if (running.canceled || !running.artifactKey) {
      return yield* finish(EXPORT_FAILURE_CLASS.CANCELED);
    }
    const { artifactKey } = running;

    let cursor: string | null = null;
    let totalCount = 0;
    let totalBytes = 0;
    // One durable step per page, `snapshot page N`: names are history.
    for (let page = 1; ; page += 1) {
      const recorded: SnapshotPage = yield* steps.run(
        `snapshot page ${page}`,
        BACKEND_STEP,
        () =>
          Effect.gen(function* () {
            const snapshot = yield* takeSnapshotPage(cursor);
            yield* backendCall(() =>
              backend.exports().recordExportProgress({
                jobId,
                processedCount: totalCount + snapshot.addedCount,
                stage: "snapshotting",
              })
            );
            const canceled =
              !snapshot.isDone &&
              (yield* backendCall(() =>
                backend.exports().isCancelRequested({ jobId })
              ));
            return { ...snapshot, canceled };
          })
      );
      pages.push(recorded);
      totalCount += recorded.addedCount;
      totalBytes += recorded.addedBytes;
      if (
        totalCount > MAX_EXPORT_CARDS ||
        totalBytes + totalCount * PER_CARD_JSON_BYTES > MAX_EXPORT_BYTES
      ) {
        yield* Effect.logWarning("[workflows/export] cap exceeded").pipe(
          Effect.annotateLogs({ jobId })
        );
        return yield* finish(EXPORT_FAILURE_CLASS.CAP_EXCEEDED);
      }
      if (recorded.isDone) {
        break;
      }
      if (recorded.canceled) {
        return yield* finish(EXPORT_FAILURE_CLASS.CANCELED);
      }
      cursor = recorded.cursor;
    }

    // A retried build must write the same manifest, or its checkpoint (keyed
    // by the manifest's ETag) never matches and every attempt starts over.
    const createdAtMs = yield* steps.run("archive clock", BACKEND_STEP, () =>
      Effect.sync(() => Date.now())
    );
    archiveStarted = artifactKey;
    const archive: ArchiveResult = yield* steps
      .run("build archive", ARCHIVE_STEP, () =>
        buildArchive(artifactKey, createdAtMs)
      )
      .pipe(
        Effect.catch((error) =>
          Effect.logError("[workflows/export] archive failed").pipe(
            Effect.annotateLogs({ error: errorMessage(causeOf(error)), jobId }),
            Effect.as<ArchiveResult>({
              failureClass: EXPORT_FAILURE_CLASS.ARCHIVE_FAILED,
              ok: false,
            })
          )
        )
      );
    if (!archive.ok) {
      return yield* finish(archive.failureClass);
    }
    const { ok: _ok, ...completed } = archive;
    yield* steps.run("complete export", BACKEND_STEP, () =>
      backendCall(async () => {
        await backend.exports().completeExport({
          ...completed,
          jobId,
        });
        return null;
      })
    );
    settled = true;
    return { status: "ready" } satisfies { status: ExportOutcome };
  });

  return runReported(
    run,
    body().pipe(
      Effect.tapCause(() =>
        settled
          ? Effect.void
          : fail(EXPORT_FAILURE_CLASS.UNKNOWN).pipe(
              Effect.catchCause((cause) =>
                Effect.logError(
                  "[workflows/export] could not fail the job"
                ).pipe(
                  Effect.annotateLogs({
                    error: errorMessage(failureOf(cause)),
                    jobId,
                  })
                )
              )
            )
      )
    ),
    backend
  );
};
