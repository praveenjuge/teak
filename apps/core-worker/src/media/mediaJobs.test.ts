import { describe, expect, test } from "bun:test";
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

const setup = async (
  answer: (call: RendererCall) => Response | Promise<Response>,
  key = SOURCE
) => {
  const bucket = new FakeBucket();
  await bucket.put(key, SOURCE_BYTES, {
    httpMetadata: { contentType: "video/mp4" },
  });
  const pool = fakeRendererPool(answer);
  return {
    bucket,
    calls: pool.calls,
    env: { BUCKET: bucket as never, MEDIA_RENDERER: pool.namespace },
  };
};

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
  test("stores the frame and the scrub sprite, and returns the media facts", async () => {
    const { bucket, calls, env } = await setup(videoAnswer(true));
    const { body, outcome } = await runOp(env, "extract-video-frame", {
      destinationKey: FRAME,
      scrubDestinationKey: SCRUB,
      sourceKey: SOURCE,
    });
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
  });

  test.each([
    ["another user's namespace", "users/other/cards/c/scrub/s.jpg"],
    ["the frame key", FRAME],
  ])("refuses a scrub key in %s", async (_name, scrubDestinationKey) => {
    const { calls, env } = await setup(videoAnswer(true));
    const { body, outcome } = await runOp(env, "extract-video-frame", {
      destinationKey: FRAME,
      scrubDestinationKey,
      sourceKey: SOURCE,
    });
    expect(outcome).toBe("INVALID_INPUT");
    expect(body.error?.message).toBe("invalid_storage_key");
    expect(calls).toEqual([]);
  });

  test("answers a retryable RENDERER_UNAVAILABLE when every instance is busy", async () => {
    const { bucket, calls, env } = await setup(() =>
      rendererError(503, "busy")
    );
    const { body, outcome } = await runOp(
      { ...env, MEDIA_RENDERER_INSTANCES: "3" },
      "extract-video-frame",
      { destinationKey: FRAME, sourceKey: SOURCE }
    );
    expect(outcome).toBe("RENDERER_UNAVAILABLE");
    expect(body.error).toMatchObject({
      code: "RENDERER_UNAVAILABLE",
      retryable: true,
    });
    expect(calls).toHaveLength(3);
    expect(bucket.objects.has(FRAME)).toBe(false);
  });
});

describe("extract-animation-palette", () => {
  const GIF = "users/u/cards/c/file/loop.gif";

  test("refuses a source outside the upload namespace", async () => {
    const { calls, env } = await setup(() => rendererResponse({}), GIF);
    const { outcome } = await runOp(env, "extract-animation-palette", {
      sourceKey: "../etc/passwd",
    });
    expect(outcome).toBe("INVALID_INPUT");
    expect(calls).toEqual([]);
  });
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
        run: async (_model: string, args: Record<string, unknown>) => {
          const input = args.audio as {
            body: ReadableStream;
            contentType: string;
          };
          runs.push({
            bytes: (await new Response(input.body).arrayBuffer()).byteLength,
            contentType: input.contentType,
          });
          const answer = answers.shift();
          if (answer instanceof Error) {
            throw answer;
          }
          return { text: answer };
        },
      },
      runs,
    };
  };

  test("returns facts, both waveforms and a transcript of the converted audio", async () => {
    const { calls, env } = await setup(audioAnswer("converted"), audio);
    const { ai, runs } = fakeAi(["hello there"]);
    const { body, outcome } = await runOp({ ...env, AI: ai }, "process-audio", {
      mimeType: "audio/ogg",
      sourceKey: audio,
      transcribe: true,
    });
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
  });
});

describe("media job failures, as Effects", () => {
  const PDF = "users/u/cards/c/file/doc.pdf";

  test("a declined PDF has no text instead of failing", async () => {
    const { env } = await setup(() => rendererError(415, "encrypted"), PDF);
    const result = await Effect.runPromise(pdfText(env, PDF, 10_000_000));
    expect(result.text).toBe("");
  });

  test("a missing PDF fails with source_not_found", async () => {
    const { env } = await setup(() => rendererError(500, "never"));
    const error = await Effect.runPromise(
      Effect.flip(pdfText(env, PDF, 10_000_000))
    );
    expect(error).toMatchObject({
      _tag: "OpFailure",
      code: "source_not_found",
    });
  });

  test("a probe without facts fails as declined, which catchIf can handle", async () => {
    const { env } = await setup(() => rendererResponse({ facts: null }));
    const outcome = await Effect.runPromise(
      mediaProbe(env, SOURCE).pipe(
        Effect.map(() => "probed"),
        Effect.catchIf(
          (error) => error instanceof RendererDeclined,
          () => Effect.succeed("declined")
        )
      )
    );
    expect(outcome).toBe("declined");
  });

  test("a frame R2 won't store fails with MediaStoreFailed", async () => {
    const { bucket, env } = await setup(videoAnswer(false));
    const failing = {
      ...env,
      BUCKET: {
        get: bucket.get.bind(bucket),
        put: () => Promise.reject(new Error("r2 write failed")),
      } as never,
    };
    const error = await Effect.runPromise(
      Effect.flip(
        videoFrame(failing, { destinationKey: FRAME, sourceKey: SOURCE })
      )
    );
    expect(error).toBeInstanceOf(MediaStoreFailed);
    expect((error as MediaStoreFailed).key).toBe(FRAME);
  });
});
