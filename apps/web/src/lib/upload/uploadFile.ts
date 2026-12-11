import type { CardErrorCode, CardType } from "@teak/shared/constants";
import {
  CARD_ERROR_CODES,
  MAX_FILE_SIZE,
  MULTIPART_UPLOAD_THRESHOLD,
} from "@teak/shared/constants";
import { inferFileFormat, isGenericMimeType } from "@teak/shared/fileFormats";
import { Cause, Effect, Exit, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import {
  type AdditionalFileMetadata,
  buildAdditionalFileMetadata,
} from "./mediaMetadata";
import {
  type MultipartUploadDependencies,
  uploadMultipartFile,
} from "./multipart";
import {
  isAbortError,
  putUpload,
  uploadEtag,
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

/** A refusal the upload decided on itself, with the code it shows. */
export class UploadRejected extends Error {
  readonly code?: CardErrorCode;

  constructor(error: FileUploadError) {
    super(error.message);
    this.name = "UploadRejected";
    this.code = error.code;
  }
}

export interface UploadAndCreateCardArgs {
  additionalMetadata?: AdditionalFileMetadata;
  cardType: CardType;
  content?: string;
  fileName: string;
  fileSize: number;
  fileType: string;
}

export interface UploadAndCreateCardResult {
  error?: string;
  errorCode?: CardErrorCode | (string & {});
  success: boolean;
  uploadKey?: string;
  uploadUrl?: string;
}

export interface FinalizeUploadedCardArgs {
  additionalMetadata?: AdditionalFileMetadata;
  cardType: CardType;
  content?: string;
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

export interface FileUploadDependencies
  extends Partial<MultipartUploadDependencies> {
  finalizeUploadedCard: (
    args: FinalizeUploadedCardArgs
  ) => Effect.Effect<FinalizeUploadedCardResult, unknown>;
  uploadAndCreateCard: (
    args: UploadAndCreateCardArgs
  ) => Effect.Effect<UploadAndCreateCardResult, unknown>;
}

/** The words a refusal shows, already translated. */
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
  options: { additionalMetadata?: AdditionalFileMetadata; content?: string };
  report: (progress: number) => void;
}

/** How one upload ended. */
export type FileUploadOutcome =
  | { readonly cardId: string; readonly outcome: "uploaded" }
  | { readonly outcome: "cancelled" }
  | { readonly error: unknown; readonly outcome: "failed" };

/**
 * Uploads one file and makes its card: checks it, reads its metadata, sends
 * it (in parts when it's large), then creates the card. Interrupting it
 * stops every request still in flight. A failure answers what it stands
 * for: a step's own error (a `/v1` refusal), an `UploadRejected`, or one of
 * the pipeline's tagged errors.
 */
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
  const additionalMetadata = yield* Effect.promise(() =>
    buildAdditionalFileMetadata(file, options.additionalMetadata)
  );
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
  const cardType = fileFormat.cardType;
  const fileType = isGenericMimeType(file.type)
    ? fileFormat.mimeType
    : file.type;

  let uploadKey: string;
  let fileEtag: string | undefined;
  if (
    file.size >= MULTIPART_UPLOAD_THRESHOLD &&
    prepareMultipartUpload &&
    recordMultipartPart &&
    completeMultipartUpload
  ) {
    const completed = yield* uploadMultipartFile({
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
  } else {
    const signed = yield* uploadStep("uploadAndCreateCard", () =>
      uploadAndCreateCard({
        fileName: file.name,
        fileType,
        fileSize: file.size,
        cardType,
        content: options.content,
        additionalMetadata,
      })
    );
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
    report(25);
    const response = yield* putUpload(signed.uploadUrl, file, fileType);
    fileEtag = uploadEtag(response);
  }
  report(75);

  const finalized = yield* uploadStep("finalizeUploadedCard", () =>
    finalizeUploadedCard({
      fileKey: uploadKey,
      fileName: file.name,
      fileSize: file.size,
      fileType,
      fileEtag,
      cardType,
      content: options.content,
      additionalMetadata,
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
