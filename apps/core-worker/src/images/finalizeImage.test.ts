import { describe, expect } from "bun:test";
import { it } from "@teak/effect-test";
import { Effect } from "effect";
import { MediaStoreFailed } from "../media/mediaJobs";
import { OpFailure } from "../opFailure";
import { failed, failureText } from "../test/effects";
import {
  FakeBucket,
  fakeRendererPool,
  makePng,
  type RendererCall,
  rendererError,
  rendererResponse,
} from "../test/testsupport";
import { finalizeImage } from "./finalizeImage";
import { ImageFetchFailed } from "./imageFacts";

const SECRET = "finalize-test-secret";
const NOW = 1_800_000_000;
const SOURCE_KEY = "users/u1/cards/pending/file/photo.png";
const DEST_KEY = "users/u1/cards/stored/file/photo.png";

interface BindingInfo {
  format: string;
  height: number;
  width: number;
}

const makeEnv = ({
  bytes = makePng(32, 24),
  contentType = "image/png",
  info,
  renderer = () => rendererError(415, "unsupported"),
}: {
  bytes?: Uint8Array;
  contentType?: string;
  info: BindingInfo | Error | null;
  renderer?: (call: RendererCall) => Response;
}) => {
  const bucket = new FakeBucket();
  bucket.objects.set(SOURCE_KEY, { bytes, httpMetadata: { contentType } });
  const pool = fakeRendererPool(renderer);
  return {
    rendererCalls: pool.calls,
    MEDIA_RENDERER: pool.namespace,
    BUCKET: bucket as unknown as R2Bucket,
    FILES_SIGNING_SECRET: SECRET,
    IMAGES: {
      info: () => {
        if (info instanceof Error) {
          return Promise.reject(info);
        }
        if (info === null) {
          return Promise.reject(new Error("9412: not an image"));
        }
        return Promise.resolve({ ...info, fileSize: bytes.length });
      },
    },
  } as unknown as Parameters<typeof finalizeImage>[0] & {
    rendererCalls: RendererCall[];
  };
};

const failingProbe = (async () =>
  new Response(null, { status: 503 })) as typeof fetch;

const runOp = (
  env: ReturnType<typeof makeEnv>,
  params: Record<string, unknown> = {},
  imageFetch: typeof fetch = failingProbe
) =>
  finalizeImage(
    env,
    {
      destinationKey: DEST_KEY,
      sourceKey: SOURCE_KEY,
      ...params,
    },
    "https://files.teakvault.com",
    imageFetch,
    NOW
  );

describe("finalize-image-upload", () => {
  it.live("commits a decodable image and returns trusted facts", () =>
    Effect.gen(function* () {
      const env = makeEnv({ info: { format: "png", height: 24, width: 32 } });
      const result = yield* runOp(env);

      expect(result.decodedFormat).toBe("image/png");
      expect(result.width).toBe(32);
      expect(result.height).toBe(24);
      expect(result.destinationKey).toBe(DEST_KEY);
      expect(result.storedFileSize).toBe(makePng(32, 24).length);
      expect(
        (env.BUCKET as unknown as FakeBucket).storedBytes(DEST_KEY)
      ).toEqual(makePng(32, 24));
      const put =
        (env.BUCKET as unknown as FakeBucket).puts.find(
          (entry) => entry.key === DEST_KEY
        ) ?? null;
      expect(put?.httpMetadata).toEqual({ contentType: "image/png" });
    })
  );

  it.live("rejects spoofed MIME types that do not decode as images", () =>
    Effect.gen(function* () {
      const env = makeEnv({
        contentType: "text/plain",
        info: { format: "text", height: 10, width: 10 },
      });
      expect(yield* failureText(runOp(env))).toContain("not_an_image");
    })
  );

  it.live(
    "stores the decoded image type instead of client upload metadata",
    () =>
      Effect.gen(function* () {
        const env = makeEnv({
          contentType: "image/png",
          info: { format: "jpeg", height: 24, width: 32 },
        });
        const result = yield* runOp(env);
        const put = (env.BUCKET as unknown as FakeBucket).puts.find(
          (entry) => entry.key === DEST_KEY
        );

        expect(result.decodedFormat).toBe("image/jpeg");
        expect(result.storedMimeType).toBe("image/jpeg");
        expect(put?.httpMetadata?.contentType).toBe("image/jpeg");
      })
  );

  it.live(
    "never decodes a small file whose header declares too many pixels",
    () =>
      Effect.gen(function* () {
        // 2100×2100 of one colour compresses to a few kilobytes; decoding it
        // needs tens of megabytes, and 8000×8000 needs 580 MB.
        const bytes = makePng(2100, 2100);
        expect(bytes.length).toBeLessThan(1024 * 1024);
        const env = makeEnv({ bytes, info: new Error("decode failed") });
        expect(yield* failureText(runOp(env))).toContain("not_an_image");
        expect(env.rendererCalls).toEqual([]);
        expect(
          (env.BUCKET as unknown as FakeBucket).storedBytes(DEST_KEY)
        ).toBeNull();
      })
  );

  it.live("rejects structurally plausible images with corrupt pixel data", () =>
    Effect.gen(function* () {
      const bytes = makePng(32, 24).slice();
      bytes[45] = ((bytes[45] ?? 0) + 1) % 256;
      const env = makeEnv({
        bytes,
        info: new Error("decode failed"),
      });

      expect(yield* failureText(runOp(env))).toContain("not_an_image");
      expect(env.rendererCalls.map((call) => call.path)).toEqual([
        "/animation/palette?frames=1",
      ]);
      expect(
        (env.BUCKET as unknown as FakeBucket).storedBytes(DEST_KEY)
      ).toBeNull();
    })
  );

  it.live(
    "accepts an image Cloudflare rejects once the renderer decodes it",
    () =>
      Effect.gen(function* () {
        const env = makeEnv({
          info: new Error("decode failed"),
          renderer: () =>
            rendererResponse({
              facts: {
                audioCodec: null,
                durationSeconds: null,
                format: "png_pipe",
                hasAudio: false,
                hasVideo: true,
                height: 24,
                videoCodec: "png",
                width: 32,
              },
              palette: ["#112233"],
            }),
        });
        const result = yield* runOp(env);
        expect(result).toMatchObject({
          decodedFormat: "image/png",
          height: 24,
          width: 32,
        });
      })
  );

  it.live(
    "an unreachable renderer fails the fallback for a retry, not as not_an_image",
    () =>
      Effect.gen(function* () {
        const env = makeEnv({
          info: new Error("decode failed"),
          renderer: () => rendererError(500, "internal"),
        });
        expect(yield* failed(runOp(env))).toMatchObject({
          message: expect.stringContaining("renderer_unavailable"),
        });
      })
  );

  it.live("rejects oversized dimensions", () =>
    Effect.gen(function* () {
      const env = makeEnv({
        info: { format: "jpeg", height: 24_000, width: 20_000 },
      });
      expect(yield* failureText(runOp(env))).toContain(
        "image_dimensions_too_large"
      );
    })
  );

  it.live("detects source changes between upload and finalization", () =>
    Effect.gen(function* () {
      const env = makeEnv({ info: { format: "png", height: 24, width: 32 } });
      expect(
        yield* failureText(runOp(env, { expectedSize: 999_999 }))
      ).toContain("source_changed");
    })
  );

  it.live("refuses to promote bytes replaced after decode verification", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      const png = makePng(32, 24);
      bucket.objects.set(SOURCE_KEY, {
        bytes: png,
        httpMetadata: { contentType: "image/png" },
      });
      let decodeCount = 0;
      const env = {
        BUCKET: bucket as unknown as R2Bucket,
        FILES_SIGNING_SECRET: SECRET,
        IMAGES: {
          info: (stream: ReadableStream<Uint8Array>) => {
            decodeCount += 1;
            void stream.cancel();
            if (decodeCount === 1) {
              bucket.objects.set(SOURCE_KEY, {
                bytes: new TextEncoder().encode("malicious replacement"),
                httpMetadata: { contentType: "text/plain" },
              });
            }
            return Promise.resolve({
              fileSize: png.length,
              format: "png",
              height: 24,
              width: 32,
            });
          },
        },
      } as unknown as Parameters<typeof finalizeImage>[0] & {
        rendererCalls: RendererCall[];
      };

      expect(yield* failureText(runOp(env))).toContain("source_changed");
      expect(bucket.storedBytes(DEST_KEY)).toBeNull();
    })
  );
});

describe("finalizeImage failures", () => {
  it.live(
    "a failed copy is a MediaStoreFailed, thrown as its cause by the op",
    () =>
      Effect.gen(function* () {
        const env = makeEnv({ info: { format: "png", height: 24, width: 32 } });
        const putError = new Error("r2 put down");
        (env.BUCKET as unknown as { put: () => Promise<never> }).put = () =>
          Promise.reject(putError);

        const failure = yield* Effect.flip(
          finalizeImage(
            env,
            { destinationKey: DEST_KEY, sourceKey: SOURCE_KEY },
            "https://files.teakvault.com",
            failingProbe,
            NOW
          )
        );
        expect(failure).toBeInstanceOf(MediaStoreFailed);
        expect((failure as MediaStoreFailed).key).toBe(DEST_KEY);
        expect(yield* failed(runOp(env))).toBe(putError);
      })
  );

  it.live("an unreachable URL probe is an ImageFetchFailed", () =>
    Effect.gen(function* () {
      const env = makeEnv({
        info: { format: "image/svg+xml", height: 1, width: 1 },
      });
      const fetchError = new Error("probe offline");
      const failure = yield* Effect.flip(
        finalizeImage(
          env,
          { destinationKey: DEST_KEY, sourceKey: SOURCE_KEY },
          "https://files.teakvault.com",
          (() => Promise.reject(fetchError)) as unknown as typeof fetch,
          NOW
        )
      );
      expect(failure).toBeInstanceOf(ImageFetchFailed);
      expect((failure as ImageFetchFailed).cause).toBe(fetchError);
    })
  );

  it.live("a changed source is OpFailure source_changed", () =>
    Effect.gen(function* () {
      const env = makeEnv({ info: { format: "png", height: 24, width: 32 } });
      const failure = yield* Effect.flip(
        finalizeImage(
          env,
          {
            destinationKey: DEST_KEY,
            expectedSize: 1,
            sourceKey: SOURCE_KEY,
          },
          "https://files.teakvault.com",
          failingProbe,
          NOW
        )
      );
      expect(failure).toBeInstanceOf(OpFailure);
      expect((failure as OpFailure).code).toBe("source_changed");
    })
  );
});
