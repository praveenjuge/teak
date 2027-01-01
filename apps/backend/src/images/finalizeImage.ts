import { imageTypeForExtension } from "@teak/shared/files/mediaTypes";
import { Effect } from "effect";
import type { CoreEnv as Env } from "../index";
import type { ContainerError } from "../media/containerPool";
import { MediaStoreFailed } from "../media/mediaJobs";
import { OpFailure } from "../ops/opFailure";
import {
  FILES_PROCESSOR_VERSION,
  type FilesFinalizeImageParams,
  type FilesFinalizeImageResult,
  nowInSeconds,
} from "../protocol";
import { FilesBucket, R2ReadFailed } from "../services";
import {
  BMP_MEMORY_FACTOR,
  bmpLayout,
  bmpToPng,
  isBmp,
  MAX_BMP_BYTES,
} from "./bmp";
import { inspectImageContainer } from "./imageContainer";
import {
  bindingImageInfo,
  type ImageFetchFailed,
  type RasterInfo,
  readCloudflareImageInfo,
  urlProbeImageInfo,
} from "./imageFacts";
import {
  discardBody,
  isSvgObject,
  type SourceVersion,
  type StoredSvgError,
  storedSvg,
  unchanged,
} from "./svg";

const MAX_CONTAINER_FALLBACK_BYTES = 1024 * 1024;
const MAX_IMAGE_DIMENSION = 10_000;

/**
 * Pictures up to this size are held in memory, so one read serves both the
 * decode and the copy.
 */
export const MAX_SINGLE_READ_BYTES = 8 * 1024 * 1024;

const isBmpKey = (key: string) => key.toLowerCase().endsWith(".bmp");

const maxSingleRead = (key: string) =>
  isBmpKey(key) ? MAX_BMP_BYTES : MAX_SINGLE_READ_BYTES;

/**
 * What every upload finishing in this isolate may hold between them: the
 * isolate has 128 MB for all its work. Past it, a picture is streamed.
 */
export const MAX_HELD_BYTES = 32 * 1024 * 1024;
let heldBytes = 0;

export interface FinalizeImageFacts {
  decodedFormat: string;
  height: number | null;
  width: number | null;
}

export const normalizeDecodedFormat = (
  raw: string,
  objectKey: string
): string => {
  const normalized = raw.trim().toLowerCase();
  if (normalized.includes("/")) {
    return normalized.startsWith("image/") ? normalized : "";
  }
  return (
    imageTypeForExtension(normalized) ??
    (objectKey.toLowerCase().endsWith(`.${normalized}`)
      ? `image/${normalized}`
      : "")
  );
};

const rasterFacts = (
  info: RasterInfo,
  sourceKey: string
): FinalizeImageFacts | null => {
  const decodedFormat = normalizeDecodedFormat(info.format, sourceKey);
  return decodedFormat && info.width && info.height
    ? { decodedFormat, height: info.height, width: info.width }
    : null;
};

export type FinalizeImageError =
  ContainerError | ImageFetchFailed | MediaStoreFailed | StoredSvgError;

const svgFacts = (
  env: Env,
  sourceKey: string,
  expected: SourceVersion
): Effect.Effect<FinalizeImageFacts, StoredSvgError> =>
  storedSvg(env, sourceKey, 64, { expected }).pipe(
    Effect.map((rendered) => ({
      decodedFormat: "image/svg+xml",
      height: rendered.originalHeight,
      width: rendered.originalWidth,
    }))
  );

const rasterInfoFacts = (
  env: Env,
  sourceKey: string,
  expected: SourceVersion,
  origin: string,
  imageFetch: typeof fetch,
  now: number
): Effect.Effect<
  FinalizeImageFacts | null,
  OpFailure | R2ReadFailed | ImageFetchFailed
> =>
  Effect.gen(function* () {
    const bindingInfo = yield* bindingImageInfo(env, sourceKey, expected);
    // The binding gives an SVG no raster dimensions; the URL probe reads them.
    if (bindingInfo && bindingInfo.format !== "image/svg+xml") {
      const facts = rasterFacts(bindingInfo, sourceKey);
      if (!facts) {
        return yield* new OpFailure("not_an_image");
      }
      return facts;
    }
    const probed = yield* urlProbeImageInfo(
      env,
      sourceKey,
      origin,
      imageFetch,
      now
    );
    return probed ? rasterFacts(probed, sourceKey) : null;
  });

const validatedContainerFacts = (
  env: Env,
  sourceKey: string,
  expected: SourceVersion
): Effect.Effect<
  FinalizeImageFacts,
  OpFailure | R2ReadFailed | ContainerError
> =>
  Effect.gen(function* () {
    if (expected.size > MAX_CONTAINER_FALLBACK_BYTES) {
      return yield* new OpFailure("not_an_image");
    }
    const object = yield* readSource(env.BUCKET, sourceKey);
    yield* unchanged(object, expected).pipe(
      Effect.tapError(() => discardBody(object))
    );
    const bytes = yield* Effect.tryPromise({
      try: () => object.arrayBuffer(),
      catch: (cause) => new R2ReadFailed({ cause, key: sourceKey }),
    });
    const facts = yield* inspectImageContainer(env, new Uint8Array(bytes));
    if (!facts) {
      return yield* new OpFailure("not_an_image");
    }
    return facts;
  });

const readSource = (
  bucket: R2Bucket,
  key: string
): Effect.Effect<R2ObjectBody, OpFailure | R2ReadFailed> =>
  FilesBucket.use((files) => files.get(key)).pipe(
    Effect.provide(FilesBucket.layer(bucket)),
    Effect.flatMap((object) =>
      object
        ? Effect.succeed(object)
        : Effect.fail(new OpFailure("source_not_found"))
    )
  );

const checkExpected = (
  source: SourceVersion,
  params: FilesFinalizeImageParams
): Effect.Effect<void, OpFailure> =>
  (params.expectedEtag && source.httpEtag !== params.expectedEtag) ||
  (typeof params.expectedSize === "number" &&
    source.size !== params.expectedSize)
    ? Effect.fail(new OpFailure("source_changed"))
    : Effect.void;

const checkDimensions = (
  facts: FinalizeImageFacts
): Effect.Effect<void, OpFailure> =>
  (facts.width !== null && facts.width > MAX_IMAGE_DIMENSION) ||
  (facts.height !== null && facts.height > MAX_IMAGE_DIMENSION)
    ? Effect.fail(new OpFailure("image_dimensions_too_large"))
    : Effect.void;

const storeImage = (
  env: Env,
  destinationKey: string,
  source: R2Object,
  body: ReadableStream | Uint8Array,
  facts: FinalizeImageFacts
): Effect.Effect<FilesFinalizeImageResult, MediaStoreFailed> =>
  Effect.tryPromise({
    try: () =>
      env.BUCKET.put(destinationKey, body, {
        httpMetadata: {
          ...source.httpMetadata,
          contentType: facts.decodedFormat,
        },
        customMetadata: {
          ...source.customMetadata,
          decodedFormat: facts.decodedFormat,
          processorVersion: FILES_PROCESSOR_VERSION,
          sourceEtag: source.httpEtag,
        },
      }),
    catch: (cause) => new MediaStoreFailed({ cause, key: destinationKey }),
  }).pipe(
    Effect.map((stored) => ({
      decodedFormat: facts.decodedFormat,
      destinationKey,
      height: facts.height,
      sourceEtag: source.httpEtag,
      storedEtag: stored.httpEtag,
      storedFileSize:
        body instanceof Uint8Array ? body.byteLength : source.size,
      storedMimeType: facts.decodedFormat,
      width: facts.width,
    }))
  );

/** No decoder after this one reads a BMP, so it is stored as a PNG. */
const finalizedBmp = (
  env: Env,
  destinationKey: string,
  source: R2Object,
  bytes: Uint8Array
): Effect.Effect<
  FilesFinalizeImageResult,
  MediaStoreFailed | OpFailure | R2ReadFailed
> =>
  Effect.gen(function* () {
    const layout = yield* bmpLayout(bytes);
    const facts = {
      decodedFormat: "image/png",
      height: layout.height,
      width: layout.width,
    };
    yield* checkDimensions(facts);
    const png = yield* bmpToPng(bytes, layout);
    return yield* storeImage(env, destinationKey, source, png, facts);
  }).pipe(
    Effect.catchTags({
      BmpNotConverted: ({ cause }) =>
        Effect.fail(new R2ReadFailed({ cause, key: source.key })),
      BmpRefused: () => Effect.fail(new OpFailure("not_an_image")),
    })
  );

/**
 * A picture that couldn't be held in memory goes the slower way, which can't
 * read a BMP: that one fails as a read that may pass, and is tried again.
 */
const notHeld = (key: string): Effect.Effect<null, R2ReadFailed> =>
  isBmpKey(key)
    ? Effect.fail(new R2ReadFailed({ cause: new Error("bmp_not_held"), key }))
    : Effect.succeed(null);

const finalizedFromMemory = (
  env: Env,
  images: ImagesBinding,
  { destinationKey, sourceKey }: FilesFinalizeImageParams,
  source: R2ObjectBody
): Effect.Effect<
  FilesFinalizeImageResult | null,
  MediaStoreFailed | OpFailure | R2ReadFailed
> =>
  Effect.gen(function* () {
    // A body that breaks off mid-read is read again, step by step.
    const bytes = yield* Effect.tryPromise(() => source.arrayBuffer()).pipe(
      Effect.map((buffer) => new Uint8Array(buffer)),
      Effect.catch(() => Effect.succeed(null))
    );
    if (!bytes) {
      return yield* notHeld(sourceKey);
    }
    if (isBmp(bytes)) {
      return yield* finalizedBmp(env, destinationKey, source, bytes);
    }
    const info = yield* Effect.tryPromise(() =>
      images.info(new Blob([bytes]).stream())
    ).pipe(
      Effect.map(readCloudflareImageInfo),
      Effect.catch(() => Effect.succeed(null))
    );
    if (!info || info.format === "image/svg+xml") {
      return null;
    }
    const facts = rasterFacts(info, sourceKey);
    if (!facts) {
      return yield* new OpFailure("not_an_image");
    }
    yield* checkDimensions(facts);
    return yield* storeImage(env, destinationKey, source, bytes, facts);
  });

/**
 * The usual picture: one read, decoded from memory, and the very bytes that
 * decoded are stored. Null when it's too big, when the read breaks off, or when
 * the binding can't answer for it (an SVG, a file it calls broken), for the
 * slower path that reads the source again at each step.
 */
const finalizedFromOneRead = (
  env: Env,
  params: FilesFinalizeImageParams
): Effect.Effect<
  FilesFinalizeImageResult | null,
  MediaStoreFailed | OpFailure | R2ReadFailed
> =>
  Effect.gen(function* () {
    const { expectedSize, sourceKey } = params;
    const images = env.IMAGES;
    if (
      !images ||
      (expectedSize ?? 0) > maxSingleRead(sourceKey) ||
      isSvgObject(sourceKey)
    ) {
      return null;
    }
    const source = yield* readSource(env.BUCKET, sourceKey);
    yield* checkExpected(source, params).pipe(
      Effect.tapError(() => discardBody(source))
    );
    if (
      source.size > maxSingleRead(sourceKey) ||
      isSvgObject(sourceKey, source.httpMetadata?.contentType)
    ) {
      yield* discardBody(source);
      return null;
    }
    // A large BMP takes all there is, so it waits for the others to finish.
    const needed = isBmpKey(sourceKey)
      ? Math.min(source.size * BMP_MEMORY_FACTOR, MAX_HELD_BYTES)
      : source.size;
    return yield* Effect.acquireUseRelease(
      // Checked and taken in one step, so uploads side by side can't both take
      // the last of it.
      Effect.sync(() => {
        const fits = heldBytes + needed <= MAX_HELD_BYTES;
        heldBytes += fits ? needed : 0;
        return fits;
      }),
      (fits) =>
        fits
          ? finalizedFromMemory(env, images, params, source)
          : Effect.andThen(discardBody(source), notHeld(sourceKey)),
      (fits) =>
        Effect.sync(() => {
          heldBytes -= fits ? needed : 0;
        })
    );
  });

const finalizedStepByStep = (
  env: Env,
  params: FilesFinalizeImageParams,
  origin: string,
  imageFetch: typeof fetch,
  at?: number
): Effect.Effect<FilesFinalizeImageResult, FinalizeImageError> =>
  Effect.gen(function* () {
    const now = at ?? (yield* nowInSeconds);
    const { destinationKey, sourceKey } = params;
    const metadata = yield* FilesBucket.use((files) =>
      files.head(sourceKey)
    ).pipe(Effect.provide(FilesBucket.layer(env.BUCKET)));
    if (!metadata) {
      return yield* new OpFailure("source_not_found");
    }
    yield* checkExpected(metadata, params);

    const facts = isSvgObject(sourceKey, metadata.httpMetadata?.contentType)
      ? yield* svgFacts(env, sourceKey, metadata)
      : ((yield* rasterInfoFacts(
          env,
          sourceKey,
          metadata,
          origin,
          imageFetch,
          now
        )) ??
        // Cloudflare can reject a small browser-compatible image as
        // incomplete. Accept that edge case only after validating the
        // complete, bounded container and reading trusted dimensions.
        (yield* validatedContainerFacts(env, sourceKey, metadata)));
    yield* checkDimensions(facts);

    const source = yield* readSource(env.BUCKET, sourceKey);
    yield* unchanged(source, metadata).pipe(
      Effect.tapError(() => discardBody(source))
    );
    return yield* storeImage(env, destinationKey, source, source.body, facts);
  });

export const finalizeImage = (
  env: Env,
  params: FilesFinalizeImageParams,
  origin: string,
  imageFetch: typeof fetch = fetch,
  at?: number
): Effect.Effect<FilesFinalizeImageResult, FinalizeImageError> =>
  Effect.flatMap(finalizedFromOneRead(env, params), (finalized) =>
    finalized
      ? Effect.succeed(finalized)
      : finalizedStepByStep(env, params, origin, imageFetch, at)
  );
