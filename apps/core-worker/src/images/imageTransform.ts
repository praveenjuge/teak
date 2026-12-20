import {
  FILES_IMAGE_SOURCE_PATH,
  FILES_IMAGE_WIDTH_PARAM,
  type FilesImageRendition,
  parseFilesImagePath,
  parseFilesImageSourcePath,
  requestedImageWidth,
} from "@teak/shared/files/images";
import { Clock, Data, Effect } from "effect";
import { objectIsFrozen } from "../deletionGate";
import type { CoreEnv as Env } from "../index";
import {
  buildImageSigningPayload,
  buildImageSourceSigningPayload,
  checkSignedExpiry,
  hmacSha256HexEffect,
  verifyHmacHexEffect,
} from "../protocol";
import { FilesBucket, type R2ReadFailed, runThrowingCause } from "../services";
import { imagesBindingOutput } from "./imagesBinding";
import { isSvgObject, MAX_SVG_SOURCE_BYTES } from "./svg";
import { renderSvgToPng } from "./svgRenderer";

const IMAGE_URL_MAX_TTL_SECONDS = 8 * 24 * 60 * 60;
const SOURCE_URL_TTL_SECONDS = 5 * 60;
const IMAGE_CACHE_CONTROL = "private, max-age=518400, immutable";
const IMAGE_EDGE_CACHE_CONTROL = "public, max-age=518400, immutable";
const BROWSER_SAFE_TRANSCODE_TYPES = new Set([
  "image/avif",
  "image/jpeg",
  "image/webp",
]);
const imageEdgeCache: Cache | null =
  typeof caches === "undefined" ? null : caches.default;

const MAX_RENDITION_ASPECT = 8;

export const IMAGE_RENDITIONS = {
  tiny: { edge: 48, quality: 60 },
  compact: { edge: 256, quality: 80 },
  grid: { edge: 512, quality: 80 },
  detail: { edge: 1600, quality: 85 },
} as const satisfies Record<
  FilesImageRendition,
  { edge: number; quality: number }
>;

/** Image Resizing could not be reached, or returned unreadable content. */
export class ImageFetchFailed extends Data.TaggedError("ImageFetchFailed")<{
  readonly cause: unknown;
}> {}

type ImageFetch = (
  input: RequestInfo | URL,
  init?: RequestInit & { cf?: { image?: Record<string, unknown> } }
) => Promise<Response>;

/**
 * The rendition from Cloudflare's URL transformations, which fetch the
 * original back from this Worker with a short-lived signed source URL.
 */
export const privateImageSource = Effect.fn("privateImageSource")(function* (
  env: Env,
  origin: string,
  key: string,
  image: Record<string, unknown>,
  imageFetch: ImageFetch = fetch as ImageFetch,
  now?: number
) {
  const nowSeconds = now ?? Math.floor((yield* Clock.currentTimeMillis) / 1000);
  const sourceExpiresAt = String(nowSeconds + SOURCE_URL_TTL_SECONDS);
  const sourceSignature = yield* hmacSha256HexEffect(
    env.FILES_SIGNING_SECRET,
    buildImageSourceSigningPayload({ expiresAt: sourceExpiresAt, key })
  );
  const sourceUrl = new URL(
    `${origin}${FILES_IMAGE_SOURCE_PATH}/${encodeURIComponent(key)}`
  );
  return yield* Effect.tryPromise({
    try: (signal) =>
      imageFetch(sourceUrl, {
        signal,
        headers: {
          Authorization: `Teak ${sourceExpiresAt}:${sourceSignature}`,
        },
        cf: {
          image: {
            ...image,
            "origin-auth": "share-publicly",
          },
        },
      }),
    catch: (cause) => new ImageFetchFailed({ cause }),
  });
});

export const fetchPrivateImageSource = (
  env: Env,
  origin: string,
  key: string,
  image: Record<string, unknown>,
  imageFetch: ImageFetch = fetch as ImageFetch,
  now = Math.floor(Date.now() / 1000)
): Promise<Response> =>
  Effect.runPromise(
    privateImageSource(env, origin, key, image, imageFetch, now).pipe(
      Effect.mapError((error) => error.cause)
    )
  );

// `width`: a narrower width the rendition's URL asked for with `?w=`
// (`requestedImageWidth` in @teak/shared/files/images).
const renditionBounds = (
  rendition: FilesImageRendition,
  width?: number
): { height: number; width: number } => {
  const edge = width ?? IMAGE_RENDITIONS[rendition].edge;
  return { height: edge * MAX_RENDITION_ASPECT, width: edge };
};

export const buildImageTransformOptions = (
  rendition: FilesImageRendition,
  accept?: string | null,
  width?: number
): Record<string, unknown> => {
  const preset = IMAGE_RENDITIONS[rendition];
  const format = preferredFormat(accept ?? null);
  return {
    anim: true,
    fit: "scale-down",
    metadata: "none",
    quality: preset.quality,
    sharpen: 1,
    ...renditionBounds(rendition, width),
    ...(format ? { format } : {}),
  };
};

const isExpiredOrInvalid = (expiresAt: string | null, now: number): boolean =>
  !expiresAt ||
  checkSignedExpiry(expiresAt, IMAGE_URL_MAX_TTL_SECONDS, now) !== "valid";

export const preferredFormat = (
  accept: string | null
): "avif" | "webp" | undefined => {
  const normalized = accept?.toLowerCase() ?? "";
  if (normalized.includes("image/avif")) {
    return "avif";
  }
  return normalized.includes("image/webp") ? "webp" : undefined;
};

const ANIMATED_SOURCE_TYPES = new Set(["image/gif", "image/webp"]);

// The binding encodes animation only as GIF or WebP, and rejects AVIF output
// with anim: true even for a still source (ERROR 9401). Sources that can
// animate keep their frames as WebP, which every AVIF-capable browser decodes;
// everything else is encoded still in the negotiated format.
const bindingOutput = (
  accept: string | null,
  contentType: string
): { anim: boolean; format: "image/avif" | "image/webp" } | null => {
  const format = preferredFormat(accept);
  if (!format) {
    return null;
  }
  if (ANIMATED_SOURCE_TYPES.has(contentType)) {
    return { anim: true, format: "image/webp" };
  }
  return {
    anim: false,
    format: format === "avif" ? "image/avif" : "image/webp",
  };
};

const BINDING_TRANSFORM = { fit: "scale-down", sharpen: 1 } as const;

/**
 * The rendition from the Images binding, or null when the binding can't
 * make it (no binding, a source over its limit, no AVIF or WebP asked for,
 * or a transform that failed).
 */
export const bindingRendition = Effect.fn("bindingRendition")(function* (
  images: ImagesBinding | undefined,
  key: string,
  rendition: FilesImageRendition,
  accept: string | null,
  contentType: string,
  sourceSize: number,
  width?: number
): Effect.fn.Return<Response | null, R2ReadFailed, FilesBucket> {
  const output = bindingOutput(accept, contentType);
  if (!output) {
    return null;
  }
  const files = yield* FilesBucket;
  return yield* imagesBindingOutput(
    images,
    sourceSize,
    files.get(key),
    (binding, object) =>
      Effect.gen(function* () {
        const preset = IMAGE_RENDITIONS[rendition];
        const result = yield* Effect.tryPromise(() =>
          binding
            .input(object.body)
            .transform({
              ...BINDING_TRANSFORM,
              ...renditionBounds(rendition, width),
            })
            .output({ ...output, quality: preset.quality })
        );
        const response = result.response();
        const headers = new Headers(response.headers);
        headers.set("Content-Type", result.contentType());
        headers.set("X-Content-Type-Options", "nosniff");
        headers.set("Vary", "Accept");
        return new Response(response.body, {
          headers,
          status: response.status,
        });
      })
  );
});

const BINDING_CACHE_VERSION = [
  ...Object.values(IMAGE_RENDITIONS).map(
    ({ edge, quality }) => `${String(edge)}q${String(quality)}`
  ),
  `a${String(MAX_RENDITION_ASPECT)}`,
  `${BINDING_TRANSFORM.fit}s${String(BINDING_TRANSFORM.sharpen)}animgifwebp`,
].join("-");

export const buildBindingCacheKey = (
  url: URL,
  sourceEtag: string,
  format: "avif" | "webp",
  width?: number
): Request =>
  new Request(
    `${url.origin}${url.pathname}?binding=${BINDING_CACHE_VERSION}&etag=${encodeURIComponent(sourceEtag)}&fmt=${format}${width === undefined ? "" : `&w=${String(width)}`}`,
    { method: "GET" }
  );

const imageHeaders = (contentType: string): Headers =>
  new Headers({
    "Cache-Control": IMAGE_CACHE_CONTROL,
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    Vary: "Accept",
  });

const edgeCacheResponse = (response: Response): Response => {
  const clone = response.clone();
  const headers = new Headers(clone.headers);
  headers.set("Cache-Control", IMAGE_EDGE_CACHE_CONTROL);
  return new Response(clone.body, { headers, status: clone.status });
};

const status = (code: number) => new Response(null, { status: code });

const serveR2Object = Effect.fn("serveR2Object")(function* (
  key: string,
  method: string
) {
  const object = yield* FilesBucket.use((files) => files.get(key));
  if (!object) {
    return status(404);
  }
  const headers = imageHeaders(
    object.httpMetadata?.contentType ?? "application/octet-stream"
  );
  headers.set("ETag", object.httpEtag);
  headers.set("Content-Length", String(object.size));
  if (method === "HEAD") {
    yield* Effect.promise(() => object.body.cancel());
    return new Response(null, { headers });
  }
  return new Response(object.body, { headers });
});

const serveSvg = Effect.fn("serveSvg")(function* (
  env: Env,
  key: string,
  rendition: FilesImageRendition,
  method: string
) {
  const object = yield* FilesBucket.use((files) => files.get(key));
  if (!object) {
    return status(404);
  }
  if (object.size > MAX_SVG_SOURCE_BYTES) {
    yield* Effect.promise(() => object.body.cancel());
    return status(413);
  }
  const svg = yield* Effect.promise(() => object.arrayBuffer());
  const rendered = yield* renderSvgToPng(
    env,
    new Uint8Array(svg),
    IMAGE_RENDITIONS[rendition].edge
  ).pipe(Effect.orDie);
  const headers = imageHeaders("image/png");
  headers.set("Content-Length", String(rendered.bytes.byteLength));
  return new Response(method === "HEAD" ? null : rendered.bytes, { headers });
});

const outerSignatureRefusal = Effect.fn("outerSignatureRefusal")(function* (
  env: Env,
  url: URL,
  key: string,
  rendition: FilesImageRendition,
  now: number
) {
  const expiresAt = url.searchParams.get("exp");
  const signature = url.searchParams.get("sig");
  if (isExpiredOrInvalid(expiresAt, now) || !signature) {
    return expiresAt && Number(expiresAt) < now ? 410 : 401;
  }
  if (!expiresAt) {
    return 401;
  }
  const valid = yield* verifyHmacHexEffect(
    env.FILES_SIGNING_SECRET,
    buildImageSigningPayload({ expiresAt, key, rendition }),
    signature
  );
  return valid ? null : 403;
});

const isFrozen = (env: Env, key: string) =>
  Effect.promise(() => objectIsFrozen(env, key));

const nowSeconds = Effect.map(Clock.currentTimeMillis, (ms) =>
  Math.floor(ms / 1000)
);

const cachedResponse = (edgeCache: Cache, cacheKey: Request) =>
  Effect.map(
    Effect.promise(() => edgeCache.match(cacheKey)),
    (cached) => {
      if (!cached) {
        return null;
      }
      const headers = new Headers(cached.headers);
      headers.set("Cache-Control", IMAGE_CACHE_CONTROL);
      return new Response(cached.body, { headers, status: cached.status });
    }
  );

/**
 * The original, for Cloudflare's URL transformations only: they ask with a
 * signed `Authorization` header and say so in `Via`.
 */
export const imageSourceResponse = Effect.fn("imageSourceResponse")(function* (
  request: Request,
  env: Env,
  url = new URL(request.url),
  now?: number
): Effect.fn.Return<Response, R2ReadFailed, FilesBucket> {
  const at = now ?? (yield* nowSeconds);
  const key = parseFilesImageSourcePath(url.pathname);
  const via = request.headers.get("via")?.toLowerCase() ?? "";
  const authorization = request.headers.get("authorization") ?? "";
  const match = /^Teak ([0-9]+):([a-f0-9]{64})$/u.exec(authorization);
  if (!(key && via.includes("image-resizing") && match)) {
    return status(403);
  }
  const expiresAt = match[1] ?? "";
  const signature = match[2] ?? "";
  if (isExpiredOrInvalid(expiresAt, at)) {
    return status(403);
  }
  const valid = yield* verifyHmacHexEffect(
    env.FILES_SIGNING_SECRET,
    buildImageSourceSigningPayload({ expiresAt, key }),
    signature
  );
  if (!valid) {
    return status(403);
  }
  if (yield* isFrozen(env, key)) {
    return status(404);
  }
  return yield* serveR2Object(key, request.method.toUpperCase());
});

/**
 * The status that refuses a thumbnail URL whose path or signature doesn't
 * hold, or null: what `imageResponse` checks first, for a caller that hands
 * the request on.
 */
export const imageRequestRefusal = Effect.fn("imageRequestRefusal")(function* (
  env: Env,
  url: URL
) {
  const parsed = parseFilesImagePath(url.pathname);
  if (!parsed) {
    return 404;
  }
  return yield* outerSignatureRefusal(
    env,
    url,
    parsed.key,
    parsed.rendition,
    yield* nowSeconds
  );
});

export const imageResponse = Effect.fn("imageResponse")(function* (
  request: Request,
  env: Env,
  imageFetch: ImageFetch = fetch as ImageFetch,
  now?: number,
  ctx?: ExecutionContext,
  edgeCache: Cache | null = imageEdgeCache
): Effect.fn.Return<Response, R2ReadFailed, FilesBucket> {
  const at = now ?? (yield* nowSeconds);
  const url = new URL(request.url);
  const parsed = parseFilesImagePath(url.pathname);
  if (!parsed) {
    return status(404);
  }
  const refusal = yield* outerSignatureRefusal(
    env,
    url,
    parsed.key,
    parsed.rendition,
    at
  );
  if (refusal) {
    return status(refusal);
  }
  const width = requestedImageWidth(
    parsed.rendition,
    url.searchParams.get(FILES_IMAGE_WIDTH_PARAM)
  );
  if (width === null) {
    return status(404);
  }
  // The gate and the head are asked together; either can turn it away.
  const [frozen, metadata] = yield* Effect.all(
    [
      isFrozen(env, parsed.key),
      FilesBucket.use((files) => files.head(parsed.key)),
    ],
    { concurrency: 2 }
  );
  if (frozen || !metadata) {
    return status(404);
  }
  const contentType =
    metadata.httpMetadata?.contentType
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase() ?? "";
  const requiresBrowserSafeTranscode =
    contentType === "image/heic" || contentType === "image/heif";
  const keep = (cacheKey: Request, response: Response) => {
    if (request.method === "GET" && response.ok && edgeCache && ctx) {
      ctx.waitUntil(edgeCache.put(cacheKey, edgeCacheResponse(response)));
    }
  };
  if (isSvgObject(parsed.key, contentType || undefined)) {
    const cacheKey = new Request(`${url.origin}${url.pathname}`);
    if (request.method === "GET" && edgeCache) {
      const cached = yield* cachedResponse(edgeCache, cacheKey);
      if (cached) {
        return cached;
      }
    }
    const response = yield* serveSvg(
      env,
      parsed.key,
      parsed.rendition,
      request.method
    );
    keep(cacheKey, response);
    return response;
  }
  if (!contentType.startsWith("image/")) {
    return status(415);
  }

  const accept = request.headers.get("accept");
  const negotiatedFormat = preferredFormat(accept);
  if (env.IMAGES && negotiatedFormat) {
    const cacheKey = buildBindingCacheKey(
      url,
      metadata.httpEtag,
      negotiatedFormat,
      width
    );
    if (request.method === "GET" && edgeCache) {
      const cached = yield* cachedResponse(edgeCache, cacheKey);
      if (cached) {
        return cached;
      }
    }
    const bound = yield* bindingRendition(
      env.IMAGES,
      parsed.key,
      parsed.rendition,
      accept,
      contentType,
      metadata.size,
      width
    );
    if (bound) {
      bound.headers.set("Cache-Control", IMAGE_CACHE_CONTROL);
      bound.headers.set(
        "ETag",
        `W/"${metadata.httpEtag.replace(/"/g, "")}-${parsed.rendition}${width === undefined ? "" : `-${String(width)}`}"`
      );
      keep(cacheKey, bound);
      return new Response(request.method === "GET" ? bound.body : null, {
        headers: bound.headers,
        status: bound.status,
      });
    }
  }

  const transformOptions = buildImageTransformOptions(
    parsed.rendition,
    accept,
    width
  );
  if (!transformOptions.format && requiresBrowserSafeTranscode) {
    // HEIC/HEIF originals are not browser-safe. Always ask the URL fallback
    // for JPEG when the client did not negotiate AVIF or WebP.
    transformOptions.format = "jpeg";
  }
  const transformed = yield* privateImageSource(
    env,
    url.origin,
    parsed.key,
    transformOptions,
    imageFetch,
    at
  ).pipe(Effect.catch((error) => Effect.die(error.cause)));

  if (!transformed.ok) {
    // URL transformations read AVIF only on Enterprise plans, so an AVIF
    // original is served as stored; every browser and app Teak supports
    // decodes it.
    return BROWSER_SAFE_ORIGINALS.has(contentType)
      ? yield* serveR2Object(parsed.key, request.method)
      : status(415);
  }

  const transformedContentType =
    transformed.headers
      .get("content-type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase() ?? "";
  if (
    requiresBrowserSafeTranscode &&
    !BROWSER_SAFE_TRANSCODE_TYPES.has(transformedContentType)
  ) {
    const body = transformed.body;
    if (body) {
      yield* Effect.promise(() => body.cancel());
    }
    return status(415);
  }

  const headers = new Headers(transformed.headers);
  headers.set("Cache-Control", IMAGE_CACHE_CONTROL);
  headers.set("Vary", "Accept");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(request.method === "HEAD" ? null : transformed.body, {
    headers,
    status: transformed.status,
  });
});

const BROWSER_SAFE_ORIGINALS = new Set([
  "image/avif",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

/** Runs a handler with `env.BUCKET`; an R2 failure rejects as R2 threw. */
const respond = (
  env: Env,
  effect: Effect.Effect<Response, R2ReadFailed, FilesBucket>
): Promise<Response> => runThrowingCause(FilesBucket.layer(env.BUCKET), effect);

export const handleImageSourceRequest = (
  request: Request,
  env: Env,
  url = new URL(request.url),
  now = Math.floor(Date.now() / 1000)
): Promise<Response> =>
  respond(env, imageSourceResponse(request, env, url, now));

export const handleImageRequest = (
  request: Request,
  env: Env,
  imageFetch: ImageFetch = fetch as ImageFetch,
  now = Math.floor(Date.now() / 1000),
  ctx?: ExecutionContext,
  edgeCache: Cache | null = imageEdgeCache
): Promise<Response> =>
  respond(env, imageResponse(request, env, imageFetch, now, ctx, edgeCache));
