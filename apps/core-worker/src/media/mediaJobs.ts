import { FILES_EXTRACTED_TEXT_MAX_CHARACTERS } from "@teak/shared/files/limits";
import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { Data, Effect } from "effect";
import type { AiError } from "effect/ai";
import { TranscriptionModel } from "effect/ai";
import {
  MAX_UTF8_BYTES_PER_CHAR,
  RENDERER_JOBS,
  type RendererJob,
} from "../../container/src/protocol";
import type { WorkersAiBinding } from "../ai/aiGateway";
import {
  bucketRecording,
  isUndecodableAudio,
  transcriptionFailureOf,
  WorkersAiTranscriptionModel,
} from "../ai/transcription";
import { errorMessage } from "../errors";
import { OpFailure, runOpEffect } from "../opFailure";
import {
  FILES_SCRUB_FRAMES,
  FILES_TRANSCRIPTION_MODEL,
  FILES_WAVEFORM_BARS,
  type FilesAnimationPaletteResult,
  type FilesAudioTranscript,
  type FilesAudioWaveform,
  type FilesMediaProbeResult,
  type FilesPdfThumbnailResult,
  type FilesProcessAudioResult,
  type FilesVideoFrameResult,
  type FilesVideoScrub,
} from "../protocol";
import { FilesBucket, type R2ReadFailed } from "../services";
import { log } from "../services/logging";
import { MAX_PDF_TEXT_PAGES, textFacts } from "../storage/inspect";
import { containerStep } from "./containerPool";
import {
  RendererDeclined,
  type RendererEnv,
  type RendererError,
  type RendererManifest,
  type RendererResult,
  type RendererSource,
  renderer,
} from "./rendererClient";

export interface MediaJobsEnv extends RendererEnv {
  AI?: WorkersAiBinding;
  BUCKET: R2Bucket;
}

const MAX_RENDER_DIMENSION = 1600;
const MAX_SCRUB_FRAME_DIMENSION = 360;
const MAX_FRAME_BYTES = 10 * 1024 * 1024;
const MAX_SCRUB_BYTES = 4 * 1024 * 1024;
const MAX_PAGE_BYTES = 20 * 1024 * 1024;
const MAX_WHISPER_BYTES = 32 * 1024 * 1024;
const MAX_PDF_TEXT_BYTES =
  FILES_EXTRACTED_TEXT_MAX_CHARACTERS * MAX_UTF8_BYTES_PER_CHAR;
const MAX_SCRUB_FRAME_COUNT = 20;
const MAX_IMAGE_SIDE = 8192;

/** Storing a rendered output in R2 failed; the op answers INTERNAL. */
export class MediaStoreFailed extends Data.TaggedError("MediaStoreFailed")<{
  readonly cause: unknown;
  readonly key: string;
}> {}

/** What a media job fails with. */
export type MediaJobError = RendererError | MediaStoreFailed;

const store = (
  env: MediaJobsEnv,
  key: string,
  bytes: Uint8Array,
  contentType: string
): Effect.Effect<void, MediaStoreFailed> =>
  Effect.tryPromise({
    try: () => env.BUCKET.put(key, bytes, { httpMetadata: { contentType } }),
    catch: (cause) => new MediaStoreFailed({ cause, key }),
  }).pipe(Effect.asVoid);

/** Facts the renderer must send: without them the job is declined. */
const mediaFacts = (
  facts: RendererManifest["facts"]
): Effect.Effect<FilesMediaProbeResult, RendererDeclined> =>
  facts
    ? Effect.succeed(readMediaFacts(facts))
    : Effect.fail(new RendererDeclined("no_media_facts"));

/** A renderer job that answers `fallback` when the renderer declines it. */
const unlessDeclined = <A, B, E>(
  job: Effect.Effect<A, E>,
  fallback: () => B
): Effect.Effect<A | B, Exclude<E, RendererDeclined>> =>
  job.pipe(
    Effect.catchIf(
      (error): error is Extract<E, RendererDeclined> =>
        error instanceof RendererDeclined,
      () => Effect.succeed(fallback())
    )
  ) as Effect.Effect<A | B, Exclude<E, RendererDeclined>>;

const rendererJob = (job: RendererJob, query = "") => ({
  path: `${RENDERER_JOBS[job].path}${query}`,
  timeoutMs: RENDERER_JOBS[job].wallClockMs,
});

export const r2SourceOpener = (
  bucket: R2Bucket,
  key: string
): (() => Promise<RendererSource>) => {
  let etag: string | null = null;
  return () =>
    runOpEffect(
      Effect.gen(function* () {
        const object = yield* containerStep(() => bucket.get(key));
        if (!object) {
          throw new OpFailure("source_not_found");
        }
        if (
          (etag !== null && object.httpEtag !== etag) ||
          object.size > FILES_UPLOAD_MAX_BYTES
        ) {
          yield* containerStep(() => object.body.cancel());
          throw new OpFailure(
            etag !== null && object.httpEtag !== etag
              ? "source_changed"
              : "source_too_large"
          );
        }
        etag = object.httpEtag;
        return {
          body: object.body,
          contentType: object.httpMetadata?.contentType,
          size: object.size,
        };
      })
    );
};

const positiveNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;

const positiveInteger = (value: unknown, max: number): number | null =>
  Number.isSafeInteger(value) &&
  (value as number) > 0 &&
  (value as number) <= max
    ? (value as number)
    : null;

const shortString = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= 64
    ? value
    : null;

export const readMediaFacts = (
  facts: RendererManifest["facts"]
): FilesMediaProbeResult => {
  if (!facts) {
    throw new RendererDeclined("no_media_facts");
  }
  return {
    audioCodec: shortString(facts.audioCodec),
    container: shortString(facts.format) ?? "unknown",
    durationSeconds: positiveNumber(facts.durationSeconds),
    hasAudio: facts.hasAudio === true,
    hasVideo: facts.hasVideo === true,
    height: positiveInteger(facts.height, MAX_IMAGE_SIDE),
    videoCodec: shortString(facts.videoCodec),
    width: positiveInteger(facts.width, MAX_IMAGE_SIDE),
  };
};

export const mediaProbe = (
  env: MediaJobsEnv,
  sourceKey: string
): Effect.Effect<FilesMediaProbeResult, RendererError> =>
  renderer(env, {
    openSource: r2SourceOpener(env.BUCKET, sourceKey),
    outputs: {},
    ...rendererJob("probe"),
  }).pipe(Effect.flatMap((result) => mediaFacts(result.manifest.facts)));

export const probeMediaObject = (
  env: MediaJobsEnv,
  sourceKey: string
): Promise<FilesMediaProbeResult> => runOpEffect(mediaProbe(env, sourceKey));

const readScrub = (value: unknown): FilesVideoScrub | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  const frames = positiveInteger(record.frames, MAX_SCRUB_FRAME_COUNT);
  const frameWidth = positiveInteger(record.frameWidth, MAX_IMAGE_SIDE);
  const frameHeight = positiveInteger(record.frameHeight, MAX_IMAGE_SIDE);
  return frames && frameWidth && frameHeight
    ? { frameHeight, frameWidth, frames }
    : null;
};

const MAX_PALETTE_COLORS = 8;
const HEX_COLOR = /^#[0-9A-F]{6}$/;

const readPalette = (value: unknown): string[] | null =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= MAX_PALETTE_COLORS &&
  value.every((hex) => typeof hex === "string" && HEX_COLOR.test(hex))
    ? (value as string[])
    : null;

export const videoFrame = (
  env: MediaJobsEnv,
  keys: {
    destinationKey: string;
    scrubDestinationKey?: string | null;
    sourceKey: string;
  }
): Effect.Effect<FilesVideoFrameResult, MediaJobError> =>
  Effect.gen(function* () {
    const scrubFrames = keys.scrubDestinationKey ? FILES_SCRUB_FRAMES : 0;
    const result = yield* renderer(env, {
      openSource: r2SourceOpener(env.BUCKET, keys.sourceKey),
      outputs: {
        frame: { kind: "jpeg", maxBytes: MAX_FRAME_BYTES, required: true },
        scrub: { kind: "jpeg", maxBytes: MAX_SCRUB_BYTES, required: false },
      },
      ...rendererJob(
        "video",
        `?frameMax=${MAX_RENDER_DIMENSION}&scrubFrames=${scrubFrames}&scrubMax=${MAX_SCRUB_FRAME_DIMENSION}`
      ),
    });
    const facts = yield* mediaFacts(result.manifest.facts);
    const frame = result.parts.get("frame") as Uint8Array;
    yield* store(env, keys.destinationKey, frame, "image/jpeg");
    const sprite = result.parts.get("scrub");
    const scrub = sprite ? readScrub(result.manifest.scrub) : null;
    if (keys.scrubDestinationKey && sprite && scrub) {
      yield* store(env, keys.scrubDestinationKey, sprite, "image/jpeg");
    }
    const palette = readPalette(result.manifest.palette);
    return {
      durationSeconds: facts.durationSeconds,
      facts,
      originalHeight: facts.height,
      originalWidth: facts.width,
      ...(palette ? { palette } : {}),
      ...(keys.scrubDestinationKey
        ? { scrub: sprite && scrub ? scrub : null }
        : {}),
      storedBytes: frame.length,
      storedContentType: "image/jpeg",
    };
  });

export const extractVideoFrame = (
  env: MediaJobsEnv,
  keys: {
    destinationKey: string;
    scrubDestinationKey?: string | null;
    sourceKey: string;
  }
): Promise<FilesVideoFrameResult> => runOpEffect(videoFrame(env, keys));

const ANIMATION_PALETTE_FRAMES = 8;

export const animationPalette = (
  env: MediaJobsEnv,
  sourceKey: string
): Effect.Effect<FilesAnimationPaletteResult, RendererError> =>
  renderer(env, {
    openSource: r2SourceOpener(env.BUCKET, sourceKey),
    outputs: {},
    ...rendererJob("animationPalette", `?frames=${ANIMATION_PALETTE_FRAMES}`),
  }).pipe(
    Effect.map((result) => ({
      palette: readPalette(result.manifest.palette) ?? [],
    }))
  );

export const extractAnimationPalette = (
  env: MediaJobsEnv,
  sourceKey: string
): Promise<FilesAnimationPaletteResult> =>
  runOpEffect(animationPalette(env, sourceKey));

export interface PdfPageBytes {
  height: number;
  pageCount: number | null;
  png: Uint8Array;
  width: number;
}

export const pdfPageBytes = (
  env: MediaJobsEnv,
  sourceKey: string,
  page = 1
): Effect.Effect<PdfPageBytes, RendererError> =>
  Effect.gen(function* () {
    const result = yield* renderer(env, {
      openSource: r2SourceOpener(env.BUCKET, sourceKey),
      outputs: {
        page: { kind: "png", maxBytes: MAX_PAGE_BYTES, required: true },
      },
      // Page 1 keeps the path an older renderer image already serves.
      ...rendererJob(
        "pdfPage",
        `?max=${MAX_RENDER_DIMENSION}${page > 1 ? `&page=${page}` : ""}`
      ),
    });
    const size = result.manifest.page as Record<string, unknown> | undefined;
    const width = positiveInteger(size?.width, MAX_IMAGE_SIDE);
    const height = positiveInteger(size?.height, MAX_IMAGE_SIDE);
    if (!(width && height)) {
      return yield* new RendererDeclined("page_size_missing");
    }
    // A renderer image from before `page` draws page 1 for any page.
    if (page > 1 && result.manifest.pageNumber !== page) {
      return yield* new RendererDeclined("page_not_supported");
    }
    return {
      height,
      pageCount: positiveInteger(result.manifest.pages, 1_000_000),
      png: result.parts.get("page") as Uint8Array,
      width,
    };
  });

export const renderPdfPageBytes = (
  env: MediaJobsEnv,
  sourceKey: string,
  page = 1
): Promise<PdfPageBytes> => runOpEffect(pdfPageBytes(env, sourceKey, page));

export const pdfPage = (
  env: MediaJobsEnv,
  keys: { destinationKey: string; sourceKey: string }
): Effect.Effect<FilesPdfThumbnailResult, MediaJobError> =>
  Effect.gen(function* () {
    const { height, png, width } = yield* pdfPageBytes(env, keys.sourceKey);
    yield* store(env, keys.destinationKey, png, "image/png");
    return {
      height,
      storedBytes: png.length,
      storedContentType: "image/png",
      width,
    };
  });

export const renderPdfPage = (
  env: MediaJobsEnv,
  keys: { destinationKey: string; sourceKey: string }
): Promise<FilesPdfThumbnailResult> => runOpEffect(pdfPage(env, keys));

const noText = () => ({ facts: textFacts(""), text: "" });

/**
 * The text of a PDF, read by the renderer. Too large a file, or one the
 * renderer declines, has no text rather than failing.
 */
export const pdfText = (
  env: MediaJobsEnv,
  sourceKey: string,
  maxBytes: number
): Effect.Effect<
  { facts: Record<string, number>; text: string },
  RendererError | R2ReadFailed
> =>
  Effect.gen(function* () {
    const head = yield* FilesBucket.use((files) => files.head(sourceKey)).pipe(
      Effect.provide(FilesBucket.layer(env.BUCKET))
    );
    if (!head) {
      return yield* new OpFailure("source_not_found");
    }
    if (head.size > maxBytes || head.size > FILES_UPLOAD_MAX_BYTES) {
      return noText();
    }
    const result = yield* unlessDeclined<RendererResult, null, RendererError>(
      renderer(env, {
        openSource: r2SourceOpener(env.BUCKET, sourceKey),
        outputs: {
          text: {
            kind: "text",
            maxBytes: MAX_PDF_TEXT_BYTES,
            required: false,
          },
        },
        ...rendererJob(
          "pdfText",
          `?maxPages=${MAX_PDF_TEXT_PAGES}&maxChars=${FILES_EXTRACTED_TEXT_MAX_CHARACTERS}`
        ),
      }),
      () => null
    );
    if (!result) {
      return noText();
    }
    const bytes = result.parts.get("text");
    const text = bytes
      ? new TextDecoder()
          .decode(bytes)
          // pdftotext ends each page with a form feed.
          .replaceAll("\f", "\n")
          .slice(0, FILES_EXTRACTED_TEXT_MAX_CHARACTERS)
          .trim()
      : "";
    const pageCount = positiveInteger(result.manifest.pages, 1_000_000);
    return {
      facts: { ...textFacts(text), ...(pageCount ? { pageCount } : {}) },
      text,
    };
  });

export const extractPdfTextViaRenderer = (
  env: MediaJobsEnv,
  sourceKey: string,
  maxBytes: number
): Promise<{ facts: Record<string, number>; text: string }> =>
  runOpEffect(pdfText(env, sourceKey, maxBytes));

const readPeaks = (value: unknown, count: number): number[] | null => {
  const peaks = (value as Record<string, unknown> | null)?.[String(count)];
  return Array.isArray(peaks) &&
    peaks.length === count &&
    peaks.every((peak) => Number.isInteger(peak) && peak >= 0 && peak <= 100)
    ? (peaks as number[])
    : null;
};

export const readWaveform = (
  value: unknown
): FilesAudioWaveform | undefined => {
  const grid = readPeaks(value, FILES_WAVEFORM_BARS.grid);
  const detail = readPeaks(value, FILES_WAVEFORM_BARS.detail);
  return grid && detail ? { detail, grid } : undefined;
};

type AiBinding = NonNullable<MediaJobsEnv["AI"]>;

/** The audio as an MP3 Whisper can read, or null if the renderer declines. */
const whisperAudio = (
  env: MediaJobsEnv,
  sourceKey: string
): Effect.Effect<Uint8Array | null, RendererError> =>
  unlessDeclined<Uint8Array | null, null, RendererError>(
    renderer(env, {
      openSource: r2SourceOpener(env.BUCKET, sourceKey),
      outputs: {
        whisper: { kind: "mp3", maxBytes: MAX_WHISPER_BYTES, required: true },
      },
      ...rendererJob(
        "audio",
        `?peaks=${FILES_WAVEFORM_BARS.grid}&whisper=always`
      ),
    }).pipe(Effect.map((result) => result.parts.get("whisper") ?? null)),
    () => null
  );

const transcribed = (recording: TranscriptionModel.Recording) =>
  Effect.map(
    TranscriptionModel.transcribe({ audio: recording }),
    ({ text }): FilesAudioTranscript => ({ status: "completed", text })
  );

const failedTranscript = (
  error: AiError.AiError
): Effect.Effect<FilesAudioTranscript> => {
  if (isUndecodableAudio(error)) {
    return Effect.succeed({ reason: "audio_decode_failed", status: "failed" });
  }
  const { reason } = error;
  if (
    reason._tag === "InvalidOutputError" &&
    (reason.description === "transcription_invalid_response" ||
      reason.description === "transcript_too_large")
  ) {
    return Effect.succeed({ reason: reason.description, status: "failed" });
  }
  return Effect.as(
    Effect.sync(() =>
      log.warn("[core-worker] transcription failed", {
        message: errorMessage(transcriptionFailureOf(error) ?? error),
      })
    ),
    { reason: "transcription_failed", status: "failed" } as const
  );
};

/**
 * Whisper's transcript of the audio: the renderer's MP3 when it made one,
 * else the stored file, converted to MP3 and tried again if Whisper can't
 * decode it. Whisper's own failures become a failed transcript; a renderer
 * failure while converting fails the job.
 */
const transcribe = (
  env: MediaJobsEnv,
  ai: AiBinding,
  input: {
    converted: Uint8Array | undefined;
    mimeType: string | null;
    sourceKey: string;
  }
): Effect.Effect<FilesAudioTranscript, RendererError> => {
  const asMp3 = (data: Uint8Array) => ({ mediaType: "audio/mpeg", data });
  const firstTry = input.converted
    ? transcribed(asMp3(input.converted))
    : transcribed({
        mediaType: input.mimeType ?? "",
        data: bucketRecording(input.sourceKey),
      }).pipe(
        Effect.catchIf(isUndecodableAudio, () =>
          Effect.flatMap(whisperAudio(env, input.sourceKey), (converted) =>
            converted
              ? transcribed(asMp3(converted))
              : Effect.succeed<FilesAudioTranscript>({
                  reason: "audio_decode_failed",
                  status: "failed",
                })
          )
        )
      );
  return firstTry.pipe(
    Effect.catchTag("AiError", failedTranscript),
    Effect.provide(
      WorkersAiTranscriptionModel.layer(FILES_TRANSCRIPTION_MODEL, {
        run: (model, whisperInput) =>
          ai.run(model as never, whisperInput as never),
        openRecording: (key) =>
          runOpEffect(
            Effect.gen(function* () {
              const source = yield* containerStep(
                r2SourceOpener(env.BUCKET, key)
              );
              return {
                body: source.body,
                contentType: source.contentType ?? null,
              };
            })
          ),
      })
    )
  );
};

export const audio = (
  env: MediaJobsEnv,
  params: { mimeType: string | null; sourceKey: string; transcribe: boolean }
): Effect.Effect<FilesProcessAudioResult, RendererError> =>
  Effect.gen(function* () {
    const result = yield* renderer(env, {
      openSource: r2SourceOpener(env.BUCKET, params.sourceKey),
      outputs: {
        whisper: { kind: "mp3", maxBytes: MAX_WHISPER_BYTES, required: false },
      },
      ...rendererJob(
        "audio",
        `?peaks=${FILES_WAVEFORM_BARS.grid},${FILES_WAVEFORM_BARS.detail}&whisper=${params.transcribe ? "auto" : "never"}`
      ),
    });
    const facts = yield* mediaFacts(result.manifest.facts);
    const peaks = readWaveform(result.manifest.peaks);
    let transcript: FilesAudioTranscript;
    if (!params.transcribe) {
      transcript = { reason: "not_requested", status: "skipped" };
    } else if (env.AI) {
      const ai = env.AI;
      transcript = yield* transcribe(env, ai, {
        converted: result.parts.get("whisper"),
        mimeType: params.mimeType,
        sourceKey: params.sourceKey,
      });
    } else {
      transcript = { reason: "ai_unavailable", status: "failed" };
    }
    return { facts, ...(peaks ? { peaks } : {}), transcript };
  });

export const processAudio = (
  env: MediaJobsEnv,
  params: { mimeType: string | null; sourceKey: string; transcribe: boolean }
): Promise<FilesProcessAudioResult> => runOpEffect(audio(env, params));
