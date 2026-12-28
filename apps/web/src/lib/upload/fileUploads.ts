import type { V1Input, V1Result } from "@teak/api/operations";
import type { TeakTranslator } from "@teak/shared/i18n";
import {
  captureEvent,
  resolveSizeBucket,
} from "@teak/shared/telemetry/analytics";
import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import type { CardErrorCode } from "@teak/shared/constants";
import { CARD_ERROR_CODES } from "@teak/shared/constants";
import { normalizeErrorClass } from "@teak/shared/telemetry/telemetry";
import type {
  UploadFileResult,
  UploadMultipleFilesResultItem,
} from "@teak/shared/types";
import { Effect } from "effect";
import { sendV1Write, v1Mutation, v1Write } from "@/lib/appQueries";
import { type AppServices, writer } from "@/lib/appStore/ui";
import { cardCreated } from "@/lib/cardRefresh";
import { currentTranslations } from "@/lib/i18n";
import { NEW_CARD_READS } from "@/lib/newCard";
import { attempt } from "@/lib/scoped";
import {
  type ErrorsTranslator,
  translateErrorKey,
  translateServerMessage,
} from "@/lib/serverErrors";
import type {
  FileUploadDependencies,
  FileUploadError,
  FileUploadOutcome,
} from "@/lib/upload/uploadFile";
import { refusalOf } from "@/lib/v1Errors";

type UploadTranslator = TeakTranslator<"hooks.upload">;

export interface UploadWords {
  errors: ErrorsTranslator;
  upload: UploadTranslator;
}

export interface UploadOptions {
  content?: string;
  /** 0 to 100. */
  onProgress?: (progress: number) => Effect.Effect<void>;
  /** When a recording was made (Unix ms). */
  recordingTimestamp?: number;
  /** The same for every try of one save; the file's own when left out. */
  saveId?: string;
}

const saveIds = new WeakMap<Blob, string>();

/** One id per file, so sending it again never makes a second card. */
export const saveIdOf = (file: Blob): string => {
  const known = saveIds.get(file);
  if (known) {
    return known;
  }
  const id = crypto.randomUUID();
  saveIds.set(file, id);
  return id;
};

/** Told about each file of a batch. */
export interface EachUpload {
  /** Sent, refused, or cancelled with the rest. */
  ended: (file: File, result: UploadFileResult) => Effect.Effect<void>;
  progress: (file: File, progress: number) => Effect.Effect<void>;
}

const TELL_NOBODY: EachUpload = {
  ended: () => Effect.void,
  progress: () => Effect.void,
};

const toFileUploadError = (
  error: unknown,
  { errors, upload: t }: UploadWords
): FileUploadError => {
  const refused = refusalOf(error);
  if (refused) {
    return {
      code: refused.code as CardErrorCode,
      message: translateServerMessage(errors, refused.message),
    };
  }
  if (error instanceof Error && error.name === "UploadRejected") {
    return {
      code: (error as { code?: CardErrorCode }).code,
      message: error.message,
    };
  }
  const tag = (error as { _tag?: string } | null)?._tag;
  if (tag === "UploadTimedOut") {
    return { message: t("timedOut") };
  }
  if (tag === "UploadRefused") {
    return {
      message: t("failedWithStatus", {
        status: (error as { status: number }).status,
      }),
    };
  }
  return { message: error instanceof Error ? error.message : t("failed") };
};

const fileBucket = (mimeType?: string): string => {
  const bucket = mimeType?.split("/", 1)[0] ?? "unknown";
  return ["audio", "image", "text", "video"].includes(bucket)
    ? bucket
    : "document";
};

/** The person picked a file Teak doesn't take: an answer, not a fault. */
const isFileRefusal = (code?: string) =>
  code === CARD_ERROR_CODES.FILE_TOO_LARGE ||
  code === CARD_ERROR_CODES.UNSUPPORTED_TYPE;

/** More would only share the same connection, and hold more in memory. */
const FILES_AT_ONCE = 3;

/** Once one file meets these, every later one would only be refused too. */
const stopsTheRest = (result: UploadFileResult) =>
  !result.success &&
  (result.errorCode === CARD_ERROR_CODES.CARD_LIMIT_REACHED ||
    result.errorCode === CARD_ERROR_CODES.RATE_LIMITED);

/** Uploads through the server's `dependencies`; interrupting cancels. */
export const makeFileUploads = (
  dependencies: FileUploadDependencies,
  words: UploadWords
) => {
  const { errors, upload: t } = words;

  const uploadFile = (
    file: File,
    {
      onProgress = () => Effect.void,
      saveId = saveIdOf(file),
      ...options
    }: UploadOptions = {}
  ): Effect.Effect<UploadFileResult> => {
    const bucket = fileBucket(file.type);
    const failed = (error: unknown): UploadFileResult => {
      const { code, message } = toFileUploadError(error, words);
      captureEvent("file_upload_failed", {
        bucket,
        error_class: normalizeErrorClass(error),
        ...(code ? { error_code: code } : {}),
        size_bucket: resolveSizeBucket(file.size),
      });
      if (!isFileRefusal(code)) {
        captureClientException(error, {
          "error.code": code,
          "file.bucket": bucket,
          operation: "storage.upload",
        });
      }
      return { success: false, error: message, errorCode: code };
    };
    return attempt(() => import("@/lib/upload/uploadFile")).pipe(
      Effect.flatMap(({ fileUploadOutcome }) =>
        fileUploadOutcome({
          dependencies,
          file,
          messages: {
            createFailed: t("createFailed"),
            prepareFailed: t("prepareFailed"),
            serverMessage: (message) => translateServerMessage(errors, message),
            tooLarge: translateErrorKey(errors, "cards.FILE_TOO_LARGE"),
            unsupportedType: t("unsupportedType"),
          },
          options: { ...options, saveId },
          report: onProgress,
        })
      ),
      Effect.catch(({ cause }) =>
        Effect.succeed<FileUploadOutcome>({ error: cause, outcome: "failed" })
      ),
      Effect.tap(({ outcome }) =>
        outcome === "uploaded" ? onProgress(100) : Effect.void
      ),
      Effect.map((ended): UploadFileResult => {
        if (ended.outcome === "uploaded") {
          captureEvent("file_upload_completed", {
            bucket,
            size_bucket: resolveSizeBucket(file.size),
          });
          return { success: true, cardId: ended.cardId };
        }
        if (ended.outcome === "cancelled") {
          return { success: false, error: t("cancelled") };
        }
        return failed(ended.error);
      })
    );
  };

  /** A few files at a time; what came of each, in the files' own order. */
  const uploadFiles = (
    files: readonly File[],
    { ended, progress }: EachUpload = TELL_NOBODY
  ): Effect.Effect<UploadMultipleFilesResultItem[]> =>
    Effect.suspend(() => {
      const results = new Map<number, UploadMultipleFilesResultItem>();
      let refusedAll: UploadFileResult | undefined;
      const end = (file: File, index: number, result: UploadFileResult) =>
        Effect.suspend(() => {
          results.set(index, { file: file.name, ...result });
          return ended(file, result);
        });
      const send = (file: File, index: number) =>
        Effect.gen(function* () {
          const result =
            refusedAll ??
            (yield* uploadFile(file, {
              onProgress: (percent) => progress(file, percent),
            }));
          if (stopsTheRest(result)) {
            refusedAll ??= result;
          }
          yield* end(file, index, result);
        });
      const cancelRest = Effect.forEach(
        files,
        (file, index) =>
          Effect.suspend(() =>
            results.has(index)
              ? Effect.void
              : end(file, index, { success: false, error: t("cancelled") })
          ),
        { discard: true }
      );
      return Effect.forEach(files, send, {
        concurrency: FILES_AT_ONCE,
        discard: true,
      }).pipe(
        Effect.map(() => files.flatMap((_, index) => results.get(index) ?? [])),
        Effect.onInterrupt(() => cancelRest)
      );
    });

  return { uploadFile, uploadFiles };
};

type CreateCardInput = V1Input<"createCard">;

/**
 * A card Teak made as its file landed: nothing to send, but it joins the
 * lists where it shows without them reading again (`cardCreated`).
 */
const showMadeCard = v1Write(
  "showMadeCard",
  (id: string) => Effect.succeed(id),
  {
    invalidates: cardCreated<string, string>((cardId) => ({
      cardId,
      keys: NEW_CARD_READS,
    })),
  }
);

/** Asks for the card of an uploaded file whose upload named none. */
const createFileCard = v1Write(
  "createCard",
  (input: CreateCardInput) => sendV1Write("createCard", input),
  {
    invalidates: cardCreated<CreateCardInput, V1Result<"createCard">>(
      (_input, made) => ({
        cardId: made?.status === "inTrash" ? undefined : made?.cardId,
        keys: NEW_CARD_READS,
      })
    ),
  }
);

const refusal = (error: unknown) => {
  const refused = refusalOf(error);
  return refused
    ? Effect.succeed({
        success: false as const,
        error: refused.message,
        errorCode: refused.code,
      })
    : Effect.fail(error);
};

// Signing the upload and the bookkeeping around a large file's parts change
// nothing on screen, so they don't set queries reading again; the card the
// upload ends in does. The slow ones run at once instead of in write order.
const quiet = { invalidates: "none", ordered: false } as const;

/** Uploads to the signed-in library, in the app's language now. */
export const fileUploads: Effect.Effect<
  ReturnType<typeof makeFileUploads>,
  never,
  AppServices
> = Effect.gen(function* () {
  const { t } = (yield* currentTranslations)();
  const createUpload = yield* writer(v1Mutation("createUpload", quiet));
  const createCard = yield* writer(createFileCard);
  const cardMade = yield* writer(showMadeCard);
  const prepare = yield* writer(v1Mutation("prepareMultipartUpload", quiet));
  const complete = yield* writer(v1Mutation("completeMultipartUpload", quiet));
  const recordPart = yield* writer(
    v1Mutation("recordMultipartPart", { invalidates: "none" })
  );
  return makeFileUploads(
    {
      cardMade,
      completeMultipartUpload: ({ sessionId }) =>
        complete({ params: { sessionId } }),
      finalizeUploadedCard: ({
        card: { saveId: _, ...card },
        fileEtag,
        fileKey,
        fileName,
        fileSize,
        fileType,
      }) =>
        createCard({
          body: {
            ...card,
            ...(fileEtag ? { fileEtag } : {}),
            fileKey,
            fileName,
            ...(fileSize === undefined ? {} : { fileSize }),
            mimeType: fileType || "application/octet-stream",
          },
        }).pipe(
          Effect.map(({ cardId }) => ({ success: true as const, cardId })),
          Effect.catch(refusal)
        ),
      prepareMultipartUpload: (body) => prepare({ body }),
      recordMultipartPart: ({ sessionId, ...body }) =>
        recordPart({ params: { sessionId }, body }),
      uploadAndCreateCard: ({ card, fileName, fileSize, fileType }) =>
        createUpload({
          body: { card, fileName, fileSize, mimeType: fileType },
        }).pipe(
          Effect.map(({ cardId, fileKey, uploadUrl }) => ({
            cardId,
            success: true as const,
            uploadKey: fileKey,
            uploadUrl,
          })),
          Effect.catch(refusal)
        ),
    },
    { errors: t("errors"), upload: t("hooks.upload") }
  );
});
