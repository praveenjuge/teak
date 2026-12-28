import { test } from "bun:test";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { runOp } from "../test/opsHarness";
import {
  FakeBucket,
  fakeRendererPool,
  JPEG_BYTES,
  MP3_BYTES,
  mediaFacts,
  type RendererCall,
  rendererError,
  rendererResponse,
} from "../test/testsupport";
import { MediaStoreFailed, mediaProbe, pdfText, videoFrame } from "./mediaJobs";
import { RendererDeclined } from "./rendererClient";

const SOURCE = "users/u/cards/c/file/clip.mp4";
const FRAME = "users/u/cards/c/thumbnail/frame.jpg";
const SCRUB = "users/u/cards/c/scrub/strip.jpg";
const SOURCE_BYTES = new Uint8Array(1234).fill(7);

const setup = Effect.fnUntraced(function* (
  answer: (call: RendererCall) => Response | Promise<Response>,
  key = SOURCE
) {
  const bucket = new FakeBucket();
  yield* Effect.promise(() =>
    bucket.put(key, SOURCE_BYTES, {
      httpMetadata: { contentType: "video/mp4" },
    })
  );
  const pool = fakeRendererPool(answer);
  return {
    bucket,
    calls: pool.calls,
    env: { BUCKET: bucket as never, MEDIA_RENDERER: pool.namespace },
  };
});

const videoAnswer =
  (scrub: boolean, palette: unknown = ["#112233"]) =>
  () =>
    rendererResponse(
      {
        facts: mediaFacts({ format: "webm", videoCodec: "vp9" }),
        frame: { height: 36, timeSeconds: 1, width: 64 },
        palette,
        scrub: scrub ? { frameHeight: 18, frameWidth: 32, frames: 10 } : null,
      },
      [
        { bytes: JPEG_BYTES, name: "frame", type: "image/jpeg" },
        ...(scrub
          ? [{ bytes: JPEG_BYTES, name: "scrub", type: "image/jpeg" }]
          : []),
      ]
    );

describe("extract-video-frame", () => {
  it.live(
    "stores the frame and the scrub sprite, and returns the media facts",
    () =>
      Effect.gen(function* () {
        const { bucket, calls, env } = yield* setup(videoAnswer(true));
        const { body, outcome } = yield* Effect.promise(() =>
          runOp(env, "extract-video-frame", {
            destinationKey: FRAME,
            scrubDestinationKey: SCRUB,
            sourceKey: SOURCE,
          })
        );
        expect(outcome).toBe("ok");
        expect(body.data).toMatchObject({
          durationSeconds: 2.5,
          facts: { container: "webm", videoCodec: "vp9" },
          originalHeight: 36,
          originalWidth: 64,
          palette: ["#112233"],
          scrub: { frameHeight: 18, frameWidth: 32, frames: 10 },
          storedContentType: "image/jpeg",
        });
        expect(calls).toEqual([
          {
            bytes: SOURCE_BYTES.length,
            instance: expect.stringMatching(/^renderer-\d$/),
            path: "/video?frameMax=1600&scrubFrames=10&scrubMax=360",
          },
        ]);
        expect(bucket.objects.get(FRAME)?.bytes).toEqual(JPEG_BYTES);
        expect(bucket.objects.get(SCRUB)?.httpMetadata).toEqual({
          contentType: "image/jpeg",
        });
      })
  );

  test.each([
    ["another user's namespace", "users/other/cards/c/scrub/s.jpg"],
    ["the frame key", FRAME],
  ])("refuses a scrub key in %s", (_name, scrubDestinationKey) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const { calls, env } = yield* setup(videoAnswer(true));
        const { body, outcome } = yield* Effect.promise(() =>
          runOp(env, "extract-video-frame", {
            destinationKey: FRAME,
            scrubDestinationKey,
            sourceKey: SOURCE,
          })
        );
        expect(outcome).toBe("INVALID_INPUT");
        expect(body.error?.message).toBe("invalid_storage_key");
        expect(calls).toEqual([]);
      })
    )
  );

  it.live(
    "answers a retryable RENDERER_UNAVAILABLE when every instance is busy",
    () =>
      Effect.gen(function* () {
        const { bucket, calls, env } = yield* setup(() =>
          rendererError(429, "busy")
        );
        const { body, outcome } = yield* Effect.promise(() =>
          runOp(
            { ...env, MEDIA_RENDERER_INSTANCES: "3" },
            "extract-video-frame",
            { destinationKey: FRAME, sourceKey: SOURCE }
          )
        );
        expect(outcome).toBe("RENDERER_UNAVAILABLE");
        expect(body.error).toMatchObject({
          code: "RENDERER_UNAVAILABLE",
          retryable: true,
        });
        expect(calls).toHaveLength(3);
        expect(bucket.objects.has(FRAME)).toBe(false);
      })
  );
});

describe("extract-animation-palette", () => {
  const GIF = "users/u/cards/c/file/loop.gif";

  it.live("refuses a source outside the upload namespace", () =>
    Effect.gen(function* () {
      const { calls, env } = yield* setup(() => rendererResponse({}), GIF);
      const { outcome } = yield* Effect.promise(() =>
        runOp(env, "extract-animation-palette", {
          sourceKey: "../etc/passwd",
        })
      );
      expect(outcome).toBe("INVALID_INPUT");
      expect(calls).toEqual([]);
    })
  );
});

describe("process-audio", () => {
  const audio = "users/u/cards/c/file/memo.ogg";
  const grid = Array.from({ length: 45 }, (_, index) => index);
  const detail = Array.from({ length: 200 }, (_, index) => index % 101);

  const audioAnswer =
    (
      whisper: "converted" | "native" | "skipped",
      peaks = { "45": grid, "200": detail }
    ) =>
    (call: RendererCall) => {
      const always = call.path.includes("whisper=always");
      const converted = always || whisper === "converted";
      return rendererResponse(
        {
          facts: mediaFacts({
            audioCodec: "opus",
            durationSeconds: 12.5,
            format: "ogg",
            hasAudio: true,
            hasVideo: false,
            height: null,
            videoCodec: null,
            width: null,
          }),
          peaks,
          whisper: always ? "converted" : whisper,
        },
        converted
          ? [{ bytes: MP3_BYTES, name: "whisper", type: "audio/mpeg" }]
          : []
      );
    };

  const fakeAi = (answers: Array<Error | string>) => {
    const runs: Array<{ bytes: number; contentType: string }> = [];
    return {
      ai: {
        run: (_model: string, args: Record<string, unknown>) =>
          Effect.runPromise(
            Effect.gen(function* () {
              const input = args.audio as {
                body: ReadableStream;
                contentType: string;
              };
              runs.push({
                bytes: (yield* Effect.promise(() =>
                  new Response(input.body).arrayBuffer()
                )).byteLength,
                contentType: input.contentType,
              });
              const answer = answers.shift();
              if (answer instanceof Error) {
                throw answer;
              }
              return { text: answer };
            })
          ),
      },
      runs,
    };
  };

  it.live(
    "returns facts, both waveforms and a transcript of the converted audio",
    () =>
      Effect.gen(function* () {
        const { calls, env } = yield* setup(audioAnswer("converted"), audio);
        const { ai, runs } = fakeAi(["hello there"]);
        const { body, outcome } = yield* Effect.promise(() =>
          runOp({ ...env, AI: ai }, "process-audio", {
            mimeType: "audio/ogg",
            sourceKey: audio,
            transcribe: true,
          })
        );
        expect(outcome).toBe("ok");
        expect(body.data).toEqual({
          facts: expect.objectContaining({
            container: "ogg",
            durationSeconds: 12.5,
          }),
          peaks: { detail, grid },
          transcript: { status: "completed", text: "hello there" },
        });
        expect(calls[0]?.path).toBe("/audio?peaks=45,200&whisper=auto");
        expect(runs).toEqual([
          { bytes: MP3_BYTES.length, contentType: "audio/mpeg" },
        ]);
      })
  );
});

describe("media job failures, as Effects", () => {
  const PDF = "users/u/cards/c/file/doc.pdf";

  it.live("a declined PDF has no text instead of failing", () =>
    Effect.gen(function* () {
      const { env } = yield* setup(() => rendererError(415, "encrypted"), PDF);
      const result = yield* pdfText(env, PDF, 10_000_000);
      expect(result.text).toBe("");
    })
  );

  it.live("a missing PDF fails with source_not_found", () =>
    Effect.gen(function* () {
      const { env } = yield* setup(() => rendererError(500, "never"));
      const error = yield* Effect.flip(pdfText(env, PDF, 10_000_000));
      expect(error).toMatchObject({
        _tag: "OpFailure",
        code: "source_not_found",
      });
    })
  );

  it.live(
    "a probe without facts fails as declined, which catchIf can handle",
    () =>
      Effect.gen(function* () {
        const { env } = yield* setup(() => rendererResponse({ facts: null }));
        const outcome = yield* mediaProbe(env, SOURCE).pipe(
          Effect.map(() => "probed"),
          Effect.catchIf(
            (error) => error instanceof RendererDeclined,
            () => Effect.succeed("declined")
          )
        );
        expect(outcome).toBe("declined");
      })
  );

  it.live("a frame R2 won't store fails with MediaStoreFailed", () =>
    Effect.gen(function* () {
      const { bucket, env } = yield* setup(videoAnswer(false));
      const failing = {
        ...env,
        BUCKET: {
          get: bucket.get.bind(bucket),
          put: () => Promise.reject(new Error("r2 write failed")),
        } as never,
      };
      const error = yield* Effect.flip(
        videoFrame(failing, { destinationKey: FRAME, sourceKey: SOURCE })
      );
      expect(error).toBeInstanceOf(MediaStoreFailed);
      expect((error as MediaStoreFailed).key).toBe(FRAME);
    })
  );
});
