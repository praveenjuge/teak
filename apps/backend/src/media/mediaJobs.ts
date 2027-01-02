import { cutText } from "@teak/shared/text/cutText";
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
import { OpFailure } from "../ops/opFailure";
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
import { MAX_PDF_TEXT_PAGES, textFacts } from "../storage/inspect";
import { type ContainerError, containerStep } from "./containerPool";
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
): Effect.Effect<RendererSource, ContainerError> => {
  let etag: string | null = null;
  return Effect.gen(function* () {
    const object = yield* containerStep(() => bucket.get(key));
    if (!object) {
      return yield* new OpFailure("source_not_found");
    }
    const changed = etag !== null && object.httpEtag !== etag;
    if (changed || object.size > FILES_UPLOAD_MAX_BYTES) {
      yield* containerStep(() => object.body.cancel());
      return yield* new OpFailure(
        changed ? "source_changed" : "source_too_large"
      );
    }
    etag = object.httpEtag;
    return {
      body: object.body,
      contentType: object.httpMetadata?.contentType,
      size: object.size,
    };
  });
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

/** Facts the renderer must send: without them the job is declined. */
const mediaFacts = (
  facts: RendererManifest["facts"]
): Effect.Effect<FilesMediaProbeResult, RendererDeclined> =>
  facts
    ? Effect.succeed({
        audioCodec: shortString(facts.audioCodec),
        container: shortString(facts.format) ?? "unknown",
        durationSeconds: positiveNumber(facts.durationSeconds),
        hasAudio: facts.hasAudio === true,
        hasVideo: facts.hasVideo === true,
        height: positiveInteger(facts.height, MAX_IMAGE_SIDE),
        videoCodec: shortString(facts.videoCodec),
        width: positiveInteger(facts.width, MAX_IMAGE_SIDE),
      })
    : Effect.fail(new RendererDeclined("no_media_facts"));

export const mediaProbe = (
  env: MediaJobsEnv,
  sourceKey: string
): Effect.Effect<FilesMediaProbeResult, RendererError> =>
  renderer(env, {
    openSource: r2SourceOpener(env.BUCKET, sourceKey),
    outputs: {},
    ...rendererJob("probe"),
  }).pipe(Effect.flatMap((result) => mediaFacts(result.manifest.facts)));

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

export const readPalette = (value: unknown): string[] | null =>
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

export interface PdfPageBytes {
  height: number;
  png: Uint8Array;
  width: number;
}

export const pdfPageBytes = (
  env: MediaJobsEnv,
  sourceKey: string
): Effect.Effect<PdfPageBytes, RendererError> =>
  Effect.gen(function* () {
    const result = yield* renderer(env, {
      openSource: r2SourceOpener(env.BUCKET, sourceKey),
      outputs: {
        page: { kind: "png", maxBytes: MAX_PAGE_BYTES, required: true },
      },
      ...rendererJob("pdfPage", `?max=${MAX_RENDER_DIMENSION}`),
    });
    const size = result.manifest.page as Record<string, unknown> | undefined;
    const width = positiveInteger(size?.width, MAX_IMAGE_SIDE);
    const height = positiveInteger(size?.height, MAX_IMAGE_SIDE);
    if (!(width && height)) {
      return yield* new RendererDeclined("page_size_missing");
    }
    return {
      height,
      png: result.parts.get("page") as Uint8Array,
      width,
    };
  });

export interface PdfPagePicture {
  bytes: Uint8Array;
  mediaType: string;
  pageCount: number | null;
}

/**
 * A page to read the words of: a JPEG, a tenth of a scan's size as a PNG, so
 * several can be held at once. A renderer image from before `format` ignores
 * it and answers a PNG.
 */
export const pdfPagePicture = (
  env: MediaJobsEnv,
  sourceKey: string,
  page: number
): Effect.Effect<PdfPagePicture, RendererError> =>
  Effect.gen(function* () {
    const { manifest, parts } = yield* renderer(env, {
      openSource: r2SourceOpener(env.BUCKET, sourceKey),
      outputs: {
        page: { kind: "picture", maxBytes: MAX_PAGE_BYTES, required: true },
      },
      ...rendererJob(
        "pdfPage",
        `?max=${MAX_RENDER_DIMENSION}&page=${page}&format=jpeg`
      ),
    });
    // A renderer image from before `page` draws page 1 for any page.
    if (page > 1 && manifest.pageNumber !== page) {
      return yield* new RendererDeclined("page_not_supported");
    }
    return {
      bytes: parts.get("page") as Uint8Array,
      mediaType:
        manifest.parts[0]?.type === "image/jpeg" ? "image/jpeg" : "image/png",
      pageCount: positiveInteger(manifest.pages, 1_000_000),
    };
  });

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

const noText = () => ({ facts: textFacts(""), text: "" });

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
      ? cutText(
          new TextDecoder()
            .decode(bytes)
            // pdftotext ends each page with a form feed.
            .replaceAll("\f", "\n"),
          FILES_EXTRACTED_TEXT_MAX_CHARACTERS
        ).trim()
      : "";
    const pageCount = positiveInteger(result.manifest.pages, 1_000_000);
    return {
      facts: { ...textFacts(text), ...(pageCount ? { pageCount } : {}) },
      text,
    };
  });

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
    Effect.logWarning("[backend] transcription failed", {
      message: errorMessage(transcriptionFailureOf(error) ?? error),
    }),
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
          Effect.map(
            r2SourceOpener(env.BUCKET, key),
            ({ body, contentType }) => ({
              body,
              contentType: contentType ?? null,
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
