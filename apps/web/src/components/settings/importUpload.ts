import type { V1Result } from "@teak/api/operations";
import { Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { putParts as sendParts, uploadFailureOf } from "@/lib/upload/pipeline";

const UPLOAD_CONCURRENCY = 3;

/** The parts still to send, as `POST /v1/imports` plans them. */
export type UploadPlan = Omit<V1Result<"createImport">, "id">;

export interface UploadedPart {
  etag: string;
  partNumber: number;
  size: number;
}

/**
 * Sends an import file's remaining parts, three at a time, and records each
 * one as it lands. The first failure stops the rest; interrupting it stops
 * every part in flight.
 */
export const sendImportParts = (
  file: File,
  plan: UploadPlan,
  onProgress: (percent: number) => void,
  recordPart: (part: UploadedPart) => Effect.Effect<unknown, unknown>
): Effect.Effect<void, unknown> => {
  const totalBytes = Math.max(file.size, 1);
  const alreadySent = plan.uploadedParts.reduce((total, partNumber) => {
    const start = (partNumber - 1) * plan.partSize;
    return total + Math.min(plan.partSize, file.size - start);
  }, 0);
  const percent = (bytes: number) =>
    Math.min(100, Math.round((bytes / totalBytes) * 100));
  return Effect.sync(() => onProgress(percent(alreadySent))).pipe(
    Effect.andThen(
      sendParts({
        concurrency: UPLOAD_CONCURRENCY,
        file,
        onBytes: (sent) => onProgress(percent(alreadySent + sent)),
        parts: plan.parts,
        partSize: plan.partSize,
        record: recordPart,
      })
    ),
    Effect.withSpan("import.upload"),
    Effect.provide(FetchHttpClient.layer),
    Effect.mapError(uploadFailureOf)
  );
};
