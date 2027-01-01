import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { MediaStoreFailed } from "../media/mediaJobs";
import { OpFailure } from "../ops/opFailure";
import { failed, failureText } from "../test/effects";
import {
  FakeBucket,
  fakeRendererPool,
  makePng,
  type RendererCall,
  rendererError,
  rendererResponse,
} from "../test/testsupport";
import { MAX_BMP_BYTES } from "./bmp";
import {
  finalizeImage,
  MAX_HELD_BYTES,
  MAX_SINGLE_READ_BYTES,
} from "./finalizeImage";
import { ImageFetchFailed } from "./imageFacts";
import { decodePng } from "./pngPixels";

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

/** Has the bucket report `size` for every file: real big files take seconds. */
const reportSize = (bucket: FakeBucket, size: number) => {
  const get = bucket.get.bind(bucket);
  const head = bucket.head.bind(bucket);
  bucket.get = (...args) => {
    const object = get(...args);
    return object && Object.assign(object, { size });
  };
  bucket.head = (key) => {
    const object = head(key);
    return object && Object.assign(object, { size });
  };
};

const failingProbe = (() =>
  Promise.resolve(new Response(null, { status: 503 }))) as typeof fetch;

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
      // Too big for one read, so the copy reads the source again.
      reportSize(bucket, MAX_SINGLE_READ_BYTES + 1);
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

describe("one read for the usual picture", () => {
  /** Every read of the source, in order. */
  const countReads = (env: ReturnType<typeof makeEnv>) => {
    const bucket = env.BUCKET as unknown as FakeBucket;
    const reads: string[] = [];
    const get = bucket.get.bind(bucket);
    const head = bucket.head.bind(bucket);
    bucket.get = (...args) => {
      reads.push("get");
      return get(...args);
    };
    bucket.head = (key) => {
      reads.push("head");
      return head(key);
    };
    return reads;
  };
  const info = { format: "png", height: 24, width: 32 };

  it.live("decodes and stores a picture from a single read", () =>
    Effect.gen(function* () {
      const bytes = makePng(32, 24);
      const env = makeEnv({ bytes, info });
      const reads = countReads(env);
      const result = yield* runOp(env, { expectedSize: bytes.length });

      expect(reads).toEqual(["get"]);
      expect(result).toMatchObject({
        decodedFormat: "image/png",
        height: 24,
        storedFileSize: bytes.length,
        width: 32,
      });
      const bucket = env.BUCKET as unknown as FakeBucket;
      expect(bucket.storedBytes(DEST_KEY)).toEqual(bytes);
      expect(bucket.puts.at(-1)?.httpMetadata).toEqual({
        contentType: "image/png",
      });
    })
  );

  it.live("stores the bytes that decoded, whatever replaces them after", () =>
    Effect.gen(function* () {
      const bytes = makePng(32, 24);
      const env = makeEnv({ bytes, info });
      const bucket = env.BUCKET as unknown as FakeBucket;
      let decoded: Response | undefined;
      (env as unknown as { IMAGES: unknown }).IMAGES = {
        info: (stream: ReadableStream) => {
          decoded = new Response(stream);
          bucket.objects.set(SOURCE_KEY, {
            bytes: new TextEncoder().encode("malicious replacement"),
            httpMetadata: { contentType: "text/plain" },
          });
          return Promise.resolve(info);
        },
      };
      yield* runOp(env, { expectedSize: bytes.length });
      expect(
        new Uint8Array(
          yield* Effect.promise(
            () => decoded?.arrayBuffer() ?? Promise.reject(new Error("unread"))
          )
        )
      ).toEqual(bytes);
      expect(bucket.storedBytes(DEST_KEY)).toEqual(bytes);
    })
  );

  it.live("never holds a picture over the limit in memory", () =>
    Effect.gen(function* () {
      const size = MAX_SINGLE_READ_BYTES + 1;
      const env = makeEnv({ info });
      const bucket = env.BUCKET as unknown as FakeBucket;
      reportSize(bucket, size);
      const get = bucket.get.bind(bucket);
      let held = 0;
      bucket.get = (...args) => {
        const object = get(...args);
        if (object && "arrayBuffer" in object) {
          const arrayBuffer = object.arrayBuffer.bind(object);
          object.arrayBuffer = () => {
            held += 1;
            return arrayBuffer();
          };
        }
        return object;
      };
      const reads = countReads(env);
      yield* runOp(env, { expectedSize: size });
      expect(reads).toEqual(["head", "get", "get"]);
      reads.length = 0;
      yield* runOp(env);
      expect(reads).toEqual(["get", "head", "get", "get"]);
      expect(held).toBe(0);
    })
  );

  it.live("reads again when the first read breaks off", () =>
    Effect.gen(function* () {
      const bytes = makePng(32, 24);
      const env = makeEnv({ bytes, info });
      const bucket = env.BUCKET as unknown as FakeBucket;
      const get = bucket.get.bind(bucket);
      let broken = false;
      bucket.get = (...args) => {
        const object = get(...args);
        if (!broken && object && "arrayBuffer" in object) {
          broken = true;
          object.arrayBuffer = () => Promise.reject(new Error("body lost"));
        }
        return object;
      };
      yield* runOp(env, { expectedSize: bytes.length });
      expect(broken).toBe(true);
      expect(bucket.storedBytes(DEST_KEY)).toEqual(bytes);
    })
  );

  it.live("streams the pictures past what one isolate may hold", () =>
    Effect.gen(function* () {
      const size = MAX_SINGLE_READ_BYTES;
      const fit = MAX_HELD_BYTES / size;
      const env = makeEnv({ info });
      reportSize(env.BUCKET as unknown as FakeBucket, size);
      const reads = countReads(env);
      const many = (count: number) =>
        Effect.all(
          Array.from({ length: count }, () =>
            runOp(env, { expectedSize: size })
          ),
          { concurrency: "unbounded" }
        );
      yield* many(fit + 2);
      expect(reads.filter((read) => read === "head")).toHaveLength(2);
      // Everything held is given back, after a refusal too.
      const refused = makeEnv({ info: { ...info, format: "text" } });
      reportSize(refused.BUCKET as unknown as FakeBucket, size);
      yield* failureText(runOp(refused, { expectedSize: size }));
      reads.length = 0;
      yield* many(fit);
      expect(reads).not.toContain("head");
    })
  );

  /** One red pixel, as the 24-bit BMP Windows Paint writes. */
  const redBmp = () => {
    const bytes = new Uint8Array(58);
    const view = new DataView(bytes.buffer);
    bytes.set([0x42, 0x4d]);
    view.setUint32(10, 54, true);
    view.setUint32(14, 40, true);
    view.setInt32(18, 1, true);
    view.setInt32(22, 1, true);
    view.setUint16(28, 24, true);
    bytes.set([0, 0, 255], 54);
    return bytes;
  };
  const BMP_KEY = "users/u1/cards/pending/file/scan.bmp";

  it.live("keeps a BMP, which Cloudflare can't read, as a PNG", () =>
    Effect.gen(function* () {
      const bytes = redBmp();
      const env = makeEnv({ bytes, contentType: "image/bmp", info: null });
      const bucket = env.BUCKET as unknown as FakeBucket;
      const result = yield* runOp(env, { expectedSize: bytes.length });
      const stored = bucket.storedBytes(DEST_KEY) as Uint8Array;
      expect(result).toMatchObject({
        decodedFormat: "image/png",
        height: 1,
        storedFileSize: stored.length,
        storedMimeType: "image/png",
        width: 1,
      });
      expect([...(yield* Effect.fromResult(decodePng(stored))).pixels]).toEqual(
        [255, 0, 0, 255]
      );
    })
  );

  it.live("tries a BMP again when there's no room for it now", () =>
    Effect.gen(function* () {
      const env = makeEnv({ bytes: redBmp(), info: null });
      const bucket = env.BUCKET as unknown as FakeBucket;
      bucket.objects.set(BMP_KEY, {
        bytes: redBmp(),
        httpMetadata: { contentType: "image/bmp" },
      });
      reportSize(bucket, MAX_BMP_BYTES);
      const outcomes = yield* Effect.all(
        [1, 2].map(() =>
          runOp(env, { sourceKey: BMP_KEY }).pipe(
            Effect.as("stored"),
            Effect.catchTag("R2ReadFailed", () => Effect.succeed("try again"))
          )
        ),
        { concurrency: "unbounded" }
      );
      expect(outcomes).toEqual(["stored", "try again"]);
    })
  );

  it.live("reads again for a picture the binding can't answer for", () =>
    Effect.gen(function* () {
      const bytes = makePng(32, 24);
      const env = makeEnv({ bytes, info: new Error("decode failed") });
      const probe = (() =>
        Promise.resolve(
          Response.json({ original: { format: "png", height: 24, width: 32 } })
        )) as unknown as typeof fetch;
      expect(
        yield* runOp(env, { expectedSize: bytes.length }, probe)
      ).toMatchObject({ decodedFormat: "image/png", height: 24, width: 32 });
    })
  );

  it.live("refuses what the step-by-step path refuses, storing nothing", () =>
    Effect.gen(function* () {
      const bytes = makePng(32, 24);
      const refusals = [
        [info, { expectedSize: 1 }, "source_changed"],
        [
          info,
          { expectedEtag: '"other"', expectedSize: bytes.length },
          "source_changed",
        ],
        [
          { format: "text", height: 1, width: 1 },
          { expectedSize: bytes.length },
          "not_an_image",
        ],
        [
          { format: "png", height: 24_000, width: 10 },
          { expectedSize: bytes.length },
          "image_dimensions_too_large",
        ],
      ] as const;
      for (const [decoded, params, code] of refusals) {
        const env = makeEnv({ bytes, info: decoded });
        expect(yield* failureText(runOp(env, params))).toContain(code);
        expect(
          (env.BUCKET as unknown as FakeBucket).storedBytes(DEST_KEY)
        ).toBeNull();
      }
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
