import type { CardErrorCode } from "@teak/shared/constants";
import {
  CARD_ERROR_CODES,
  MAX_FILE_SIZE,
  MULTIPART_UPLOAD_THRESHOLD,
} from "@teak/shared/constants";
import {
  inferFileFormat,
  mimeTypeForFormat,
} from "@teak/shared/files/fileFormats";
import { Cause, Data, Effect, Exit, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  type MultipartUploadDependencies,
  type UploadCard,
  uploadMultipartFile,
} from "./multipart";
import {
  isAbortError,
  putUpload,
  uploadEtag,
  uploadedCardId,
  uploadFailureOf,
  uploadStep,
} from "./pipeline";

// One file's upload as an Effect, in its own chunk: the app loads it when a
// file is first uploaded, so first paint doesn't pay for Effect's Schedule,
// HttpClient and Stream modules.

export interface FileUploadError {
  code?: CardErrorCode;
  message: string;
}

export class UploadRejected extends Data.TaggedError("UploadRejected")<
  Readonly<FileUploadError>
> {}

export interface UploadAndCreateCardArgs {
  card: UploadCard;
  fileName: string;
  fileSize: number;
  fileType: string;
}

export interface UploadAndCreateCardResult {
  /** Set when an earlier try already made the card. */
  cardId?: string;
  error?: string;
  errorCode?: CardErrorCode | (string & {});
  success: boolean;
  uploadKey?: string;
  uploadUrl?: string;
}

export interface FinalizeUploadedCardArgs {
  card: UploadCard;
  fileEtag?: string;
  fileKey: string;
  fileName: string;
  fileSize?: number;
  fileType?: string;
}

export interface FinalizeUploadedCardResult {
  cardId?: string;
  error?: string;
  errorCode?: CardErrorCode | (string & {});
  success: boolean;
}

export interface FileUploadDependencies extends Partial<MultipartUploadDependencies> {
  /** Told of a card Teak made as the file landed. */
  cardMade: (cardId: string) => Effect.Effect<unknown, unknown>;
  /** Asks for the card of a file whose upload named none. */
  finalizeUploadedCard: (
    args: FinalizeUploadedCardArgs
  ) => Effect.Effect<FinalizeUploadedCardResult, unknown>;
  uploadAndCreateCard: (
    args: UploadAndCreateCardArgs
  ) => Effect.Effect<UploadAndCreateCardResult, unknown>;
}

export interface FileUploadMessages {
  createFailed: string;
  prepareFailed: string;
  serverMessage: (message: string) => string;
  tooLarge: string;
  unsupportedType: string;
}

export interface FileUploadInput {
  dependencies: FileUploadDependencies;
  file: File;
  messages: FileUploadMessages;
  options: {
    content?: string;
    /** When a recording was made (Unix ms). */
    recordingTimestamp?: number;
    /** The same for every try of one file, so a retry makes no second card. */
    saveId: string;
  };
  report: (progress: number) => Effect.Effect<void>;
}

export type FileUploadOutcome =
  | { readonly cardId: string; readonly outcome: "uploaded" }
  | { readonly outcome: "cancelled" }
  | { readonly error: unknown; readonly outcome: "failed" };

export const fileUploadOutcome = (
  input: FileUploadInput
): Effect.Effect<FileUploadOutcome> =>
  fileUpload(input).pipe(
    Effect.provide(FetchHttpClient.layer),
    Effect.exit,
    Effect.map((exit): FileUploadOutcome => {
      if (Exit.isSuccess(exit)) {
        return { cardId: exit.value, outcome: "uploaded" };
      }
      const failure = Cause.findErrorOption(exit.cause);
      const error = Option.isSome(failure)
        ? uploadFailureOf(failure.value)
        : Cause.squash(exit.cause);
      return Cause.hasInterruptsOnly(exit.cause) || isAbortError(error)
        ? { outcome: "cancelled" }
        : { error, outcome: "failed" };
    })
  );

const fileUpload = Effect.fn("upload.file")(function* ({
  dependencies: {
    cardMade,
    completeMultipartUpload,
    finalizeUploadedCard,
    prepareMultipartUpload,
    recordMultipartPart,
    uploadAndCreateCard,
  },
  file,
  messages,
  options,
  report,
}: FileUploadInput) {
  yield* Effect.annotateCurrentSpan({
    "file.size": file.size,
    "file.type": file.type,
  });

  if (file.size > MAX_FILE_SIZE) {
    return yield* Effect.fail(
      new UploadRejected({
        message: messages.tooLarge,
        code: CARD_ERROR_CODES.FILE_TOO_LARGE,
      })
    );
  }
  const fileFormat = inferFileFormat({
    fileName: file.name,
    mimeType: file.type,
  });
  if (!fileFormat) {
    return yield* Effect.fail(
      new UploadRejected({
        message: messages.unsupportedType,
        code: CARD_ERROR_CODES.UNSUPPORTED_TYPE,
      })
    );
  }
  const fileType = mimeTypeForFormat(fileFormat, file.type);
  const { content, recordingTimestamp, saveId } = options;
  const card: UploadCard = {
    cardType: fileFormat.cardType,
    saveId,
    ...(content ? { content } : {}),
    ...(recordingTimestamp === undefined
      ? {}
      : { fileFacts: { recordingTimestamp } }),
  };
  const landed = (cardId: string) =>
    Effect.as(
      uploadStep("cardMade", () => cardMade(cardId)),
      cardId
    );

  let uploadKey: string;
  let fileEtag: string | undefined;
  let madeCardId: string | undefined;
  if (
    file.size >= MULTIPART_UPLOAD_THRESHOLD &&
    prepareMultipartUpload &&
    recordMultipartPart &&
    completeMultipartUpload
  ) {
    const completed = yield* uploadMultipartFile({
      card,
      dependencies: {
        completeMultipartUpload,
        prepareMultipartUpload,
        recordMultipartPart,
      },
      file,
      fileType,
      onProgress: report,
    });
    uploadKey = completed.uploadKey;
    fileEtag = completed.etag;
    madeCardId = completed.cardId;
  } else {
    const signed = yield* uploadStep("uploadAndCreateCard", () =>
      uploadAndCreateCard({
        fileName: file.name,
        fileType,
        fileSize: file.size,
        card,
      })
    );
    if (signed.success && signed.cardId) {
      return yield* landed(signed.cardId);
    }
    if (!(signed.success && signed.uploadKey && signed.uploadUrl)) {
      return yield* Effect.fail(
        new UploadRejected({
          message: signed.error
            ? messages.serverMessage(signed.error)
            : messages.prepareFailed,
          code: signed.errorCode as CardErrorCode | undefined,
        })
      );
    }
    uploadKey = signed.uploadKey;
    yield* report(25);
    const response = yield* putUpload(signed.uploadUrl, file, fileType);
    fileEtag = uploadEtag(response);
    madeCardId = yield* uploadedCardId(response);
  }
  yield* report(75);
  if (madeCardId) {
    return yield* landed(madeCardId);
  }

  const finalized = yield* uploadStep("finalizeUploadedCard", () =>
    finalizeUploadedCard({
      fileKey: uploadKey,
      fileName: file.name,
      fileSize: file.size,
      fileType,
      fileEtag,
      card,
    })
  );
  if (!(finalized.success && finalized.cardId)) {
    return yield* Effect.fail(
      new UploadRejected({
        message: finalized.error
          ? messages.serverMessage(finalized.error)
          : messages.createFailed,
        code: finalized.errorCode as CardErrorCode | undefined,
      })
    );
  }
  return finalized.cardId;
});
