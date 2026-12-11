import {
  documentTextObjectKey,
  isExtractedTextTruncated,
  searchPrefix,
} from "@teak/shared/documentText";
import type { FileFormat, FilePreviewFacts } from "@teak/shared/fileFormats";
import { sha256Hex } from "@teak/shared/files/hash";
import { filesCardKeyPrefix } from "@teak/shared/files/storage";
import { Data, Effect } from "effect";
import { errorMessage } from "../../errors";
import { InvalidOpInput } from "../../opFailure";
import {
  type ExtractedDocumentText,
  extractDocumentFileText,
  FILES_INSPECT_MAX_ARCHIVE_BYTES,
  FILES_INSPECT_MAX_SOURCE_BYTES,
  FILES_TRANSCRIPTION_MODEL,
  type FilesProcessAudioResult,
  normalizeImageOcrText,
} from "../../protocol";
import { call, isNonRetryable, type StepCallFailed } from "../step";
import { observeAiGeneration, type WorkflowTelemetry } from "../telemetry";
import { sanitizeTranscript } from "./aiMetadata";
import {
  type CardDoc,
  type CardJob,
  cardWrites,
  ensureObjectOwnership,
  isKeyInUserNamespace,
  type LoadedCard,
} from "./context";

const positiveNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;

const roundedSeconds = (seconds: number) => Math.round(seconds * 1000) / 1000;

export const recordMediaFacts = Effect.fn("cardProcessing.recordMediaFacts")(
  function* (job: CardJob, card: CardDoc, kind: "audio" | "video") {
    const known = card.fileMetadata ?? {};
    const complete =
      known.duration !== undefined &&
      (kind === "audio" ||
        (known.width !== undefined && known.height !== undefined));
    const fileKey = card.fileKey;
    if (!fileKey || complete) {
      return known.duration;
    }
    return yield* Effect.gen(function* () {
      const outcome = yield* job.deps.filesOp({
        op: "probe-media",
        params: { sourceKey: fileKey },
      });
      if (outcome.kind !== "ok") {
        return known.duration;
      }
      const duration = positiveNumber(outcome.data.durationSeconds);
      const width =
        kind === "video" ? positiveNumber(outcome.data.width) : null;
      const height =
        kind === "video" ? positiveNumber(outcome.data.height) : null;
      const recordedDuration =
        known.duration ??
        (duration === null ? undefined : roundedSeconds(duration));
      if (duration === null && width === null && height === null) {
        return known.duration;
      }
      yield* cardWrites(job).updateCardMediaFacts({
        cardId: job.cardId,
        ...(recordedDuration !== undefined && { duration: recordedDuration }),
        ...(width !== null && { width }),
        ...(height !== null && { height }),
      });
      return recordedDuration;
    }).pipe(
      Effect.catch((error) =>
        isNonRetryable(error)
          ? Effect.fail(error)
          : Effect.logWarning("[cardProcessing/media] probe-media failed", {
              cardId: job.cardId,
              error: errorMessage(error),
            }).pipe(Effect.as(known.duration))
      )
    );
  }
);

/** The renderer declined the audio. */
class AudioDeclined extends Data.TaggedError("AudioDeclined")<{
  readonly message: string;
}> {}

/** The audio was processed but has no transcript. */
class TranscriptUnavailable extends Data.TaggedError("TranscriptUnavailable")<{
  readonly message: string;
}> {}

export const transcribeStoredAudio = Effect.fn(
  "cardProcessing.transcribeStoredAudio"
)(function* (
  job: CardJob,
  telemetry: WorkflowTelemetry,
  { mimeType, sourceKey }: { mimeType?: string; sourceKey: string }
) {
  let processed: FilesProcessAudioResult | null = null;
  const transcribed = yield* observeAiGeneration(
    telemetry,
    {
      functionId: "teak.ai.transcript",
      model: FILES_TRANSCRIPTION_MODEL,
      traceId: job.cardId,
    },
    Effect.gen(function* () {
      const outcome = yield* job.deps.filesOp({
        op: "process-audio",
        params: {
          sourceKey,
          transcribe: true,
          ...(mimeType && { mimeType }),
        },
      });
      if (outcome.kind !== "ok") {
        return yield* new AudioDeclined({
          message: `audio_declined:${outcome.message}`,
        });
      }
      processed = outcome.data;
      const { transcript } = outcome.data;
      if (transcript.status !== "completed") {
        return yield* new TranscriptUnavailable({
          message: `transcript_unavailable:${transcript.reason}`,
        });
      }
      return {
        text: transcript.text as string | null,
        usage: {
          audioSeconds: outcome.data.facts.durationSeconds ?? undefined,
        },
      };
    })
  ).pipe(
    Effect.catchTags({
      AudioDeclined: (error) => noTranscript(job, error.message),
      TranscriptUnavailable: (error) => noTranscript(job, error.message),
    })
  );
  return {
    processed: processed as FilesProcessAudioResult | null,
    text: transcribed.text,
  };
});

const noTranscript = (job: CardJob, reason: string) =>
  Effect.logInfo(
    "[cardProcessing/media] audio processed without a transcript",
    {
      cardId: job.cardId,
      reason,
    }
  ).pipe(Effect.as({ text: null as string | null }));

/**
 * Process an audio card in one pass (`process-audio`): record its duration
 * and waveform, and return its transcript, or null when the audio has no
 * speech or could not be transcribed. Audio the renderer cannot decode
 * leaves the card unchanged. A busy or unavailable renderer throws, so the
 * metadata step retries.
 *
 * A video's soundtrack goes through the same pass; pass `recordFacts: false`
 * to keep its waveform and duration off the card.
 */
export const processAudioCard = Effect.fn("cardProcessing.processAudioCard")(
  function* (
    job: CardJob,
    telemetry: WorkflowTelemetry,
    loaded: LoadedCard,
    { recordFacts = true }: { recordFacts?: boolean } = {}
  ) {
    const { card } = loaded;
    const known = card.fileMetadata ?? {};
    if (!card.fileKey) {
      return { durationSeconds: known.duration, transcript: null } satisfies {
        durationSeconds?: number;
        transcript: string | null;
      };
    }
    const sourceKey = card.fileKey;
    if (!isKeyInUserNamespace(loaded.keyPrefix, sourceKey)) {
      return yield* Effect.fail(
        new InvalidOpInput("invalid_storage_key_namespace")
      );
    }
    const { processed: result, text } = yield* transcribeStoredAudio(
      job,
      telemetry,
      { mimeType: known.mimeType, sourceKey }
    );
    if (!result) {
      return { durationSeconds: known.duration, transcript: null } satisfies {
        durationSeconds?: number;
        transcript: string | null;
      };
    }
    const duration = positiveNumber(result.facts.durationSeconds);
    const recordedDuration =
      known.duration ??
      (duration === null ? undefined : roundedSeconds(duration));
    if (recordFacts && (recordedDuration !== known.duration || result.peaks)) {
      yield* cardWrites(job).updateCardMediaFacts({
        cardId: job.cardId,
        ...(recordedDuration !== undefined && { duration: recordedDuration }),
        ...(result.peaks && { waveform: result.peaks }),
      });
    }
    return {
      durationSeconds: recordedDuration,
      transcript:
        text === null
          ? null
          : sanitizeTranscript(text, { durationSeconds: recordedDuration }),
    } satisfies { durationSeconds?: number; transcript: string | null };
  }
);

export const buildFilePreviewFactsForKey = Effect.fn(
  "cardProcessing.buildFilePreviewFactsForKey"
)(function* (job: CardJob, sourceKey: string, format: FileFormat) {
  let mode: "css" | "zip" | null = null;
  if (["zip", "word", "powerpoint"].includes(format.id)) {
    mode = "zip";
  } else if (format.kind === "tokens" && format.language === "css") {
    mode = "css";
  }
  if (!mode) {
    return null;
  }
  const outcome = yield* job.deps.filesOp({
    op: "inspect",
    params: {
      formatId: format.id,
      maxBytes:
        mode === "zip"
          ? FILES_INSPECT_MAX_ARCHIVE_BYTES
          : FILES_INSPECT_MAX_SOURCE_BYTES,
      mode,
      sourceKey,
    },
  });
  return outcome.kind === "ok"
    ? ((outcome.data.facts as FilePreviewFacts | undefined) ?? null)
    : null;
});

export const extractFileTextForKey = (
  job: CardJob,
  sourceKey: string,
  format: FileFormat,
  card: { fileMetadata?: { kind?: string } | null }
): Effect.Effect<ExtractedDocumentText, StepCallFailed> =>
  Effect.flatMap(Effect.context<never>(), (services) =>
    call(() =>
      extractDocumentFileText(
        (params) =>
          Effect.runPromiseWith(services)(
            job.deps.filesOp({ op: "inspect", params: { ...params } })
          ),
        sourceKey,
        format,
        card
      )
    )
  );

export const readScannedPdfText = Effect.fn(
  "cardProcessing.readScannedPdfText"
)(function* (job: CardJob, sourceKey: string) {
  const outcome = yield* job.deps.filesOp({
    op: "ocr-pdf-pages",
    params: { sourceKey },
  });
  return outcome.kind === "ok"
    ? (normalizeImageOcrText(outcome.data.text) ?? "")
    : "";
});

export const storeDocumentText = Effect.fn("cardProcessing.storeDocumentText")(
  function* (
    job: CardJob,
    loaded: LoadedCard,
    extracted: { pageCount?: number; text: string }
  ) {
    const { card } = loaded;
    const text = extracted.text.trim();
    if (!text) {
      return { charCount: 0, stored: false } satisfies {
        charCount: number;
        stored: boolean;
      };
    }
    const key = documentTextObjectKey(
      filesCardKeyPrefix(loaded.keyPrefix, job.origin.vault),
      card._id,
      yield* call(() => sha256Hex(text))
    );
    const charCount = Array.from(text).length;
    if (card.documentTextKey !== key) {
      yield* ensureObjectOwnership(job, job.origin.vault, key);
      yield* call(() =>
        job.env.BUCKET.put(key, text, {
          httpMetadata: { contentType: "text/plain; charset=utf-8" },
        })
      );
    }
    yield* cardWrites(job).saveDocumentText({
      cardId: job.cardId,
      charCount,
      key,
      text: searchPrefix(text),
      truncated: isExtractedTextTruncated(text, extracted.pageCount),
    });
    return { charCount, stored: true } satisfies {
      charCount: number;
      stored: boolean;
    };
  }
);
