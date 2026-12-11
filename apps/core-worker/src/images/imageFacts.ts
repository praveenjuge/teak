import { Data, Effect } from "effect";
import type { CoreEnv as Env } from "../index";
import { OpFailure } from "../opFailure";
import { FilesBucket, type R2ReadFailed } from "../services";
import { IMAGES_BINDING_MAX_INPUT_BYTES } from "./imagesBinding";
import { fetchPrivateImageSource } from "./imageTransform";
import { discardBody, type SourceVersion, unchanged } from "./svg";

export interface RasterInfo {
  /** As Cloudflare reports it: a MIME type or a format token. */
  format: string;
  height: number | null;
  width: number | null;
}

const positiveDimension = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;

/** Reads the Images binding's `info` and the `format=json` transform alike. */
export const readCloudflareImageInfo = (value: unknown): RasterInfo | null => {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  const info = value as {
    format?: unknown;
    height?: unknown;
    original?: { format?: unknown; height?: unknown; width?: unknown };
    width?: unknown;
  };
  // The binding names the format at the top; format=json only in `original`.
  const format = info.format ?? info.original?.format;
  return {
    format: typeof format === "string" ? format : "",
    height: positiveDimension(info.original?.height ?? info.height),
    width: positiveDimension(info.original?.width ?? info.width),
  };
};

/** Image Resizing couldn't be reached, or answered a body it couldn't read. */
export class ImageFetchFailed extends Data.TaggedError("ImageFetchFailed")<{
  readonly cause: unknown;
}> {}

/** A private source through Image Resizing, with these `cf.image` options. */
export const transformedImage = (
  env: Env,
  origin: string,
  key: string,
  image: Record<string, unknown>,
  imageFetch: typeof fetch,
  now: number
): Effect.Effect<Response, ImageFetchFailed> =>
  Effect.tryPromise({
    try: () =>
      fetchPrivateImageSource(env, origin, key, image, imageFetch, now),
    catch: (cause) => new ImageFetchFailed({ cause }),
  });

/**
 * The free Images binding's info, or null when it is missing, the file is
 * over its input limit, changed since `expected`, or can't be read.
 */
export const bindingImageInfo = (
  env: Env,
  key: string,
  expected: SourceVersion
): Effect.Effect<RasterInfo | null, OpFailure | R2ReadFailed> =>
  Effect.gen(function* () {
    const images = env.IMAGES;
    if (!images || expected.size > IMAGES_BINDING_MAX_INPUT_BYTES) {
      return null;
    }
    const object = yield* FilesBucket.use((files) => files.get(key)).pipe(
      Effect.provide(FilesBucket.layer(env.BUCKET))
    );
    if (!object) {
      return yield* new OpFailure("source_not_found");
    }
    return yield* unchanged(object, expected).pipe(
      Effect.andThen(
        Effect.tryPromise(async () =>
          readCloudflareImageInfo(await images.info(object.body))
        )
      ),
      Effect.catch(() => discardBody(object).pipe(Effect.as(null)))
    );
  });

/** Image Resizing's `format=json` info, or null when it answers an error. */
export const urlProbeImageInfo = (
  env: Env,
  key: string,
  origin: string,
  imageFetch: typeof fetch,
  now: number
): Effect.Effect<RasterInfo | null, ImageFetchFailed> =>
  Effect.gen(function* () {
    const response = yield* transformedImage(
      env,
      origin,
      key,
      { anim: false, format: "json" },
      imageFetch,
      now
    );
    if (!response.ok) {
      yield* Effect.promise(
        async () => await response.body?.cancel().catch(() => undefined)
      );
      return null;
    }
    return yield* Effect.tryPromise({
      try: async () => readCloudflareImageInfo(await response.json()),
      catch: (cause) => new ImageFetchFailed({ cause }),
    });
  });
