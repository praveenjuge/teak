import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { TranscriptionModel } from "effect/ai";
import { FILES_TRANSCRIPT_MAX_BYTES } from "../protocol";
import {
  bucketRecording,
  isUndecodableAudio,
  transcriptionFailureOf,
  WorkersAiTranscriptionModel,
} from "./transcription";

interface Sent {
  contentType: string;
  model: string;
  text: string;
}

const whisper = (answer: (sent: Sent) => unknown) => {
  const sent: Sent[] = [];
  const opened: string[] = [];
  const layer = WorkersAiTranscriptionModel.layer("whisper-test", {
    run: (model, input) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const audio = input.audio as {
            body: ReadableStream;
            contentType: string;
          };
          const call = {
            contentType: audio.contentType,
            model,
            text: yield* Effect.promise(() => new Response(audio.body).text()),
          };
          sent.push(call);
          return answer(call);
        })
      ),
    openRecording: (key) => {
      opened.push(key);
      return Effect.succeed({
        body: new Blob([`stored ${key}`]).stream(),
        contentType: "audio/ogg",
      });
    },
  });
  const run = (audio: TranscriptionModel.Recording) =>
    TranscriptionModel.transcribe({ audio }).pipe(
      Effect.result,
      Effect.provide(layer)
    );
  return { opened, run, sent };
};

describe("Whisper as a TranscriptionModel", () => {
  it.live("sends bytes as a stream with their type and answers the text", () =>
    Effect.gen(function* () {
      const { run, sent } = whisper(() => ({ text: "hello there" }));
      const result = yield* run({
        mediaType: "audio/mpeg",
        data: new TextEncoder().encode("mp3 bytes"),
      });
      expect(result._tag).toBe("Success");
      expect(result._tag === "Success" && result.success.text).toBe(
        "hello there"
      );
      expect(sent).toEqual([
        { contentType: "audio/mpeg", model: "whisper-test", text: "mp3 bytes" },
      ]);
    })
  );

  it.live(
    "streams a stored file from the bucket, with its own type when none is given",
    () =>
      Effect.gen(function* () {
        const { opened, run, sent } = whisper(() => ({ text: "ok" }));
        yield* run({
          mediaType: "",
          data: bucketRecording("users/u1/a b.ogg"),
        });
        expect(opened).toEqual(["users/u1/a b.ogg"]);
        expect(sent[0]).toMatchObject({
          contentType: "audio/ogg",
          text: "stored users/u1/a b.ogg",
        });
      })
  );

  it.live(
    "an audio decode error is told apart and keeps what Whisper threw",
    () =>
      Effect.gen(function* () {
        const thrown = Object.assign(
          new Error("AiError: 3030: decode failed"),
          {
            code: 3030,
          }
        );
        const { run } = whisper(() => {
          throw thrown;
        });
        const result = yield* run({
          mediaType: "audio/x",
          data: new Uint8Array(),
        });
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(isUndecodableAudio(result.failure)).toBe(true);
          expect(transcriptionFailureOf(result.failure)).toBe(thrown);
        }
      })
  );

  it.live("an answer without text, or too long, fails as invalid output", () =>
    Effect.gen(function* () {
      const odd = yield* whisper(() => ({ text: 42 })).run({
        mediaType: "audio/mpeg",
        data: new Uint8Array(),
      });
      const long = yield* whisper(() => ({
        text: "a".repeat(FILES_TRANSCRIPT_MAX_BYTES + 1),
      })).run({ mediaType: "audio/mpeg", data: new Uint8Array() });
      for (const [result, description] of [
        [odd, "transcription_invalid_response"],
        [long, "transcript_too_large"],
      ] as const) {
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure.reason._tag).toBe("InvalidOutputError");
          expect(isUndecodableAudio(result.failure)).toBe(false);
          expect(
            (result.failure.reason as { description?: string }).description
          ).toBe(description);
        }
      }
    })
  );
});
