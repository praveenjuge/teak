import { Effect, Layer } from "effect";
import { AiError, TranscriptionModel } from "effect/ai";
import { errorMessage } from "../errors";
import { FILES_TRANSCRIPT_MAX_BYTES } from "../protocol";
import { isAudioDecodeError } from "./transcript";

// Whisper on Workers AI behind effect/ai's `TranscriptionModel`. The call
// goes straight to the AI binding with the audio as a stream (no AI Gateway:
// a retried call couldn't replay the stream), as it always has.
//
// A recording is bytes, or a file in Teak's bucket named by `bucketRecording`,
// streamed from R2 so a long recording never sits whole in memory.

/** Opens a stored file's body, for `r2:` recordings. */
export type OpenRecording = (
  key: string
) => Promise<{ body: ReadableStream; contentType: string | null }>;

export interface WorkersAiTranscriptionOptions {
  readonly openRecording: OpenRecording;
  /** The AI binding's `run`, Whisper's input in, its answer out. */
  readonly run: (model: string, input: Record<string, unknown>) => unknown;
}

const BUCKET_PROTOCOL = "r2:";

/** A recording stored in Teak's bucket at `key`, as `Recording.data`. */
export const bucketRecording = (key: string): URL =>
  new URL(`${BUCKET_PROTOCOL}${encodeURIComponent(key)}`);

const reasonFor = new WeakMap<object, unknown>();

/** What Whisper threw, for a failure that came from its call. */
export const transcriptionFailureOf = (error: AiError.AiError): unknown =>
  reasonFor.get(error.reason);

/** Whisper couldn't read the audio: worth converting it and trying again. */
export const isUndecodableAudio = (error: AiError.AiError): boolean =>
  isAudioDecodeError(transcriptionFailureOf(error));

const fail = (
  method: string,
  reason: AiError.AiErrorReason,
  cause?: unknown
) => {
  if (cause !== undefined) {
    reasonFor.set(reason, cause);
  }
  return AiError.make({
    module: "WorkersAiTranscriptionModel",
    method,
    reason,
  });
};

const audioOf = (
  open: OpenRecording,
  audio: TranscriptionModel.Recording
): Effect.Effect<
  { body: ReadableStream; contentType: string },
  AiError.AiError
> => {
  const { data, mediaType } = audio;
  if (data instanceof Uint8Array) {
    return Effect.succeed({
      body: new Blob([data]).stream(),
      contentType: mediaType,
    });
  }
  if (data instanceof URL && data.protocol === BUCKET_PROTOCOL) {
    return Effect.tryPromise({
      try: () => open(decodeURIComponent(data.pathname)),
      catch: (cause) =>
        fail(
          "transcribe",
          new AiError.InvalidUserInputError({
            description: `recording_unreadable: ${errorMessage(cause)}`,
          }),
          cause
        ),
    }).pipe(
      Effect.map(({ body, contentType }) => ({
        body,
        contentType: mediaType || contentType || "audio/mpeg",
      }))
    );
  }
  return Effect.fail(
    fail(
      "transcribe",
      new AiError.InvalidUserInputError({
        description: "Whisper takes bytes or a stored file",
      })
    )
  );
};

export const WorkersAiTranscriptionModel = {
  make: (model: string, options: WorkersAiTranscriptionOptions) =>
    TranscriptionModel.make({
      transcribe: ({ audio }) =>
        Effect.gen(function* () {
          const input = yield* audioOf(options.openRecording, audio);
          const answer = yield* Effect.tryPromise({
            try: () =>
              Promise.resolve().then(() =>
                options.run(model, {
                  audio: { body: input.body, contentType: input.contentType },
                })
              ),
            catch: (cause) =>
              fail(
                "transcribe",
                isAudioDecodeError(cause)
                  ? new AiError.InvalidUserInputError({
                      description: errorMessage(cause),
                    })
                  : new AiError.InternalProviderError({
                      description: errorMessage(cause),
                    }),
                cause
              ),
          });
          const text = (answer as { text?: unknown } | null)?.text ?? "";
          if (typeof text !== "string") {
            return yield* fail(
              "transcribe",
              new AiError.InvalidOutputError({
                description: "transcription_invalid_response",
              })
            );
          }
          if (
            new TextEncoder().encode(text).byteLength >
            FILES_TRANSCRIPT_MAX_BYTES
          ) {
            return yield* fail(
              "transcribe",
              new AiError.InvalidOutputError({
                description: "transcript_too_large",
              })
            );
          }
          return { text };
        }).pipe(
          Effect.withSpan("WorkersAi.transcribe", {
            attributes: { "ai.model": model },
          })
        ),
    }),

  layer: (model: string, options: WorkersAiTranscriptionOptions) =>
    Layer.effect(
      TranscriptionModel.TranscriptionModel,
      WorkersAiTranscriptionModel.make(model, options)
    ),
};
