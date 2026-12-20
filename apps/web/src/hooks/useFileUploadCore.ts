import type { TeakTranslator } from "@teak/i18n";
import { captureEvent, resolveSizeBucket } from "@teak/shared/analytics";
import { captureClientException } from "@teak/shared/clientTelemetry";
import type { CardErrorCode } from "@teak/shared/constants";
import { CARD_ERROR_CODES, MAX_FILES_PER_UPLOAD } from "@teak/shared/constants";
import { normalizeErrorClass } from "@teak/shared/telemetry";
import type {
  UploadFileResult,
  UploadMultipleFilesResultItem,
} from "@teak/shared/types";
import { Effect } from "effect";
import { useCallback, useRef, useState } from "react";
import { resource, useScoped } from "@/lib/scoped";
import {
  type ErrorsTranslator,
  translateErrorKey,
  translateServerMessage,
} from "@/lib/serverErrors";
import type { AdditionalFileMetadata } from "@/lib/upload/mediaMetadata";
import type {
  FileUploadDependencies,
  FileUploadError,
  FileUploadOutcome,
} from "@/lib/upload/uploadFile";
import { refusalOf } from "@/lib/v1Errors";

export type {
  FileUploadDependencies,
  FileUploadError,
  FinalizeUploadedCardArgs,
  FinalizeUploadedCardResult,
  UploadAndCreateCardArgs,
  UploadAndCreateCardResult,
} from "@/lib/upload/uploadFile";

export interface UnifiedFileUploadConfig {
  onError?: (error: FileUploadError) => void;
  onProgress?: (progress: number) => void;
  onSuccess?: (cardId: string) => void;
}

export interface FileUploadState {
  error: string | null;
  errorCode?: CardErrorCode;
  isUploading: boolean;
  progress: number;
}

export type UploadTranslator = TeakTranslator<"hooks.upload">;

export interface FileUploadTranslators {
  errors: ErrorsTranslator;
  upload: UploadTranslator;
}

const shouldCaptureUploadError = (errorCode?: CardErrorCode) =>
  errorCode !== CARD_ERROR_CODES.FILE_TOO_LARGE;

const toFileUploadError = (
  error: unknown,
  t: UploadTranslator,
  errors: ErrorsTranslator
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

/** Ends as cancelled once `signal` aborts. */
const cancelledBy = (signal: AbortSignal) =>
  Effect.callback<FileUploadOutcome>((resume) => {
    const onAbort = () => resume(Effect.succeed({ outcome: "cancelled" }));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", onAbort));
  });

const fileBucket = (mimeType?: string): string => {
  const bucket = mimeType?.split("/", 1)[0] ?? "unknown";
  return ["audio", "image", "text", "video"].includes(bucket)
    ? bucket
    : "document";
};

export function useFileUploadCore(
  dependencies: FileUploadDependencies,
  config: UnifiedFileUploadConfig,
  { errors, upload: t }: FileUploadTranslators
) {
  const [isUploading, setIsUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<FileUploadError | null>(null);
  const activeUploadAbortRef = useRef<AbortController | null>(null);
  const isUnmountedRef = useRef(false);
  const resetProgressTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  useScoped(
    () =>
      resource(() => {
        isUnmountedRef.current = false;
        return () => {
          isUnmountedRef.current = true;
          activeUploadAbortRef.current?.abort();
          if (resetProgressTimeoutRef.current) {
            clearTimeout(resetProgressTimeoutRef.current);
          }
        };
      }),
    []
  );

  const beginUpload = useCallback(() => {
    activeUploadAbortRef.current?.abort();
    if (resetProgressTimeoutRef.current) {
      clearTimeout(resetProgressTimeoutRef.current);
      resetProgressTimeoutRef.current = null;
    }

    const abortController = new AbortController();
    activeUploadAbortRef.current = abortController;
    return abortController;
  }, []);

  const finishUpload = useCallback((abortController: AbortController) => {
    if (activeUploadAbortRef.current !== abortController) {
      return;
    }

    activeUploadAbortRef.current = null;
    setIsUploading(false);

    if (abortController.signal.aborted) {
      setProgress(0);
      return;
    }

    resetProgressTimeoutRef.current = setTimeout(() => {
      setProgress(0);
      resetProgressTimeoutRef.current = null;
    }, 1000);
  }, []);

  const uploadFile = useCallback(
    (
      file: File,
      options: {
        content?: string;
        additionalMetadata?: AdditionalFileMetadata;
      } = {}
    ): Effect.Effect<UploadFileResult> =>
      Effect.suspend(() => {
        const abortController = beginUpload();
        setIsUploading(true);
        setProgress(0);
        setError(null);
        const bucket = fileBucket(file.type);
        const report = (next: number) => {
          config.onProgress?.(next);
          setProgress(next);
        };
        const failed = (error: unknown): UploadFileResult => {
          captureEvent("file_upload_failed", {
            bucket,
            error_class: normalizeErrorClass(error),
            size_bucket: resolveSizeBucket(file.size),
          });
          const fileError = toFileUploadError(error, t, errors);
          if (shouldCaptureUploadError(fileError.code)) {
            captureClientException(error, {
              "error.code": fileError.code,
              "file.bucket": bucket,
              operation: "storage.upload",
            });
          }
          setError(fileError);
          config.onError?.(fileError);
          return {
            success: false,
            error: fileError.message,
            errorCode: fileError.code,
          };
        };
        return Effect.tryPromise({
          try: () => import("@/lib/upload/uploadFile"),
          catch: (error) => error,
        }).pipe(
          Effect.flatMap(({ fileUploadOutcome }) =>
            fileUploadOutcome({
              dependencies,
              file,
              messages: {
                createFailed: t("createFailed"),
                prepareFailed: t("prepareFailed"),
                serverMessage: (message) =>
                  translateServerMessage(errors, message),
                tooLarge: translateErrorKey(errors, "cards.FILE_TOO_LARGE"),
                unsupportedType: t("unsupportedType"),
              },
              options,
              report,
            })
          ),
          Effect.catch((error) =>
            Effect.succeed<FileUploadOutcome>({ error, outcome: "failed" })
          ),
          Effect.raceFirst(cancelledBy(abortController.signal)),
          Effect.map((ended): UploadFileResult => {
            if (ended.outcome === "uploaded") {
              report(100);
              config.onSuccess?.(ended.cardId);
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
          }),
          Effect.ensuring(Effect.sync(() => finishUpload(abortController)))
        );
      }),
    [dependencies, config, beginUpload, finishUpload, t, errors]
  );

  const uploadMultipleFiles = useCallback(
    (
      files: File[],
      options: {
        content?: string;
        additionalMetadata?: AdditionalFileMetadata;
        /** Each file, as it starts and once it ends (sent or not). */
        each?: {
          ended?: (file: File, result: UploadFileResult) => void;
          started?: (file: File) => void;
        };
      } = {}
    ): Effect.Effect<UploadMultipleFilesResultItem[]> =>
      Effect.gen(function* () {
        if (files.length > MAX_FILES_PER_UPLOAD) {
          const errorInfo: FileUploadError = {
            message: translateErrorKey(errors, "cards.TOO_MANY_FILES"),
            code: CARD_ERROR_CODES.TOO_MANY_FILES,
          };
          setError(errorInfo);
          config.onError?.(errorInfo);
          return files.map((file) => {
            const result = {
              success: false as const,
              error: errorInfo.message,
              errorCode: errorInfo.code,
            };
            options.each?.ended?.(file, result);
            return { file: file.name, ...result };
          });
        }

        const results: UploadMultipleFilesResultItem[] = [];
        // Once the account is out of cards or rate limited, every later file
        // would upload in full only to be refused, so the rest are reported
        // with the same reason instead. Unmounting cancels the rest too.
        let stopped: UploadFileResult | null = null;

        for (const file of files) {
          if (!stopped && isUnmountedRef.current) {
            stopped = { success: false, error: t("cancelled") };
          }
          if (stopped) {
            options.each?.ended?.(file, stopped);
            results.push({ file: file.name, ...stopped });
            continue;
          }
          options.each?.started?.(file);
          const { each: _each, ...uploadOptions } = options;
          const result = yield* uploadFile(file, uploadOptions);
          options.each?.ended?.(file, result);
          results.push({ file: file.name, ...result });
          if (
            !result.success &&
            (result.errorCode === CARD_ERROR_CODES.CARD_LIMIT_REACHED ||
              result.errorCode === CARD_ERROR_CODES.RATE_LIMITED)
          ) {
            stopped = result;
          }
        }

        return results;
      }),
    [uploadFile, config.onError, errors, t]
  );

  const state: FileUploadState = {
    isUploading,
    progress,
    error: error?.message ?? null,
    errorCode: error?.code,
  };

  return {
    uploadFile,
    uploadMultipleFiles,
    state,
    isUploading,
    progress,
    error: error?.message ?? null,
    errorCode: error?.code,
  };
}
