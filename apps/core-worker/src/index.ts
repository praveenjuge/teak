// Before every other import: see the module.
import "./startup/quietDefinitions";
import { cache, exports, WorkerEntrypoint } from "cloudflare:workers";
import {
  FILES_IMAGE_PATH,
  FILES_IMAGE_SOURCE_PATH,
  parseFilesImagePath,
} from "@teak/shared/files/images";
import { PAGE_ARCHIVE_ROLE } from "@teak/shared/files/pageArchive";
import {
  FILES_CACHE_MAX_AGE_SECONDS,
  FILES_EDGE_CACHE_CONTROL,
  FILES_KEY_PREFIXES,
  FILES_PRIVATE_CACHE_CONTROL,
  filesExportKeyRoot,
  parseCardObjectKey,
} from "@teak/shared/files/storage";
import { FILES_PREPARED_PATH } from "@teak/shared/preparedText";
import { Effect, Result } from "effect";
import { backendEdge, backendInbound, runCrons } from "./backend";
import { storeObject } from "./backend/background/core";
import { isLocalDevWorker } from "./backend/devSeed/packs";
import type { Env as BackendEnv } from "./backend/env";
import { fromPromise, runEntryPoint } from "./boundary/entry";
import {
  gatedEnv,
  ObjectWriteBlockedError,
  objectIsFrozen,
} from "./deletionGate";
import {
  handleApiProxyRequest,
  IN_WORKER_BACKEND_ORIGIN,
  upstreamPathFor,
} from "./edge/apiProxy";
import {
  applyEdgeRateLimit,
  type EdgeRateLimitEnv,
} from "./edge/edgeRateLimit";
import { emailDelivery, emailDeps } from "./email";
import type { Deps, InboundEmailEnv } from "./email/types";
import { errorMessage } from "./errors";
import {
  handleImageRequest,
  handleImageSourceRequest,
  imageRequestRefusal,
} from "./images/imageTransform";
import { handleSiteIconRequest, isSiteIconPath } from "./images/siteIcons";
import { signedFileCheck } from "./lib";
import type { FilesOp, FilesOpParams, FilesOpResult } from "./ops";
import { runOp } from "./ops";
import { PAGE_ARCHIVE_CONTENT_SECURITY_POLICY } from "./pageArchive/inline";
import {
  type PreparedTextRead,
  preparedTextOf,
  readPreparedText,
} from "./preparedText/read";
import {
  FILES_MULTIPART_PART_PATH,
  FILES_UPLOAD_PATH,
  type FilesAiUsageAttribution,
  type FilesErrorCode,
  filesErrorEnvelope,
  multipartPartLimit,
  multipartPartUrlCheck,
  nowInSeconds,
  SIGNED_REQUEST_HEADERS,
} from "./protocol";
import { handleQueueBatch } from "./queues";
import { timedRequest } from "./requestTiming";
import type { Bindings } from "./services";
import type { TeakConfig } from "./services/config";
import { readSecret, readText, settings } from "./services/config";
import { uuidUnsafe } from "./services/crypto";
import { takeIsolateStart } from "./startup/isolate";
import { restoreStackTraces } from "./startup/quietDefinitions";
import { fileCacheTag, setFileReadsLookup } from "./storage/fileCache";
import { handleSignedUpload } from "./storage/upload";
import { isServerFault, reportServerErrorResponse } from "./telemetry";
import { runQuickCard } from "./workflows/cardProcessing/quick";
import type { QuickCardRun } from "./workflows/dispatch";
import type { BackgroundEnv } from "./workflows/runtime";
import { runInWorkflow } from "./workflows/step";

export { UserVault } from "./backend";
export { ObjectDeletionGate } from "./deletionGate";
export { LinkFetcher, MediaRenderer } from "./media/mediaRenderer";
export {
  ClusterDurableQueue,
  ClusterEntity,
  ClusterSingleton,
  ClusterWorkflow,
} from "./retiredCluster";
export {
  CardProcessingWorkflow,
  ExportWorkflow,
  ImportWorkflow,
} from "./workflows/entrypoints";

export type CoreEnv = BackgroundEnv & EdgeRateLimitEnv & InboundEmailEnv;
export type Env = CoreEnv & BackendEnv;

const decodeObjectKey = (pathname: string): string =>
  Result.try(() => decodeURIComponent(pathname.replace(/^\/+/, ""))).pipe(
    Result.getOrElse(() => "")
  );

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });

const requestIdOf = (request: Request): string =>
  request.headers.get(SIGNED_REQUEST_HEADERS.requestId) ?? uuidUnsafe();

const signedUrlError = (
  requestId: string,
  code: FilesErrorCode,
  message: string,
  status: number,
  retryable = false
): Response => {
  const response = json(
    filesErrorEnvelope({ code, message, requestId, retryable }),
    status
  );
  allowAnyOriginForSignedUrl(response.headers);
  return response;
};

const methodNotAllowed = (
  request: Request,
  allow: "POST" | "PUT"
): Response => {
  const response = signedUrlError(
    requestIdOf(request),
    "INVALID_INPUT",
    `Method must be ${allow}`,
    405
  );
  response.headers.set("Allow", allow);
  return response;
};

const allowAnyOriginForSignedUrl = (headers: Headers): void => {
  headers.set("Access-Control-Allow-Origin", "*");
  headers.set("Access-Control-Allow-Methods", "GET, HEAD, PUT, OPTIONS");
  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type, Range, If-None-Match"
  );
  headers.set(
    "Access-Control-Expose-Headers",
    "Content-Length, Content-Range, Content-Disposition, ETag, Accept-Ranges"
  );
  headers.set("Access-Control-Max-Age", "86400");
};

const corsPreflight = (): Response => {
  const headers = new Headers();
  allowAnyOriginForSignedUrl(headers);
  return new Response(null, { status: 204, headers });
};

/** The Cache API's largest object; export archives reach 5 GB. */
const EDGE_CACHE_MAX_BYTES = 512 * 1024 * 1024;

const handleMultipartPart = Effect.fnUntraced(function* (
  request: Request,
  env: CoreEnv,
  url: URL
) {
  const requestId = requestIdOf(request);
  const part = yield* multipartPartUrlCheck(
    readSecret(env, settings.filesSigningSecret) ?? "",
    url
  );
  if (!part.ok) {
    return signedUrlError(requestId, part.code, part.message, part.status);
  }
  const { key, partNumber, size: boundSize, uploadId } = part;
  const contentLength = Number.parseInt(
    request.headers.get("content-length") ?? "",
    10
  );
  if (!(request.body && Number.isSafeInteger(contentLength))) {
    return signedUrlError(
      requestId,
      "INVALID_INPUT",
      "Multipart part Content-Length is required",
      411
    );
  }
  if (
    contentLength <= 0 ||
    contentLength > multipartPartLimit(boundSize) ||
    (boundSize !== null && contentLength !== boundSize)
  ) {
    return signedUrlError(
      requestId,
      "PAYLOAD_TOO_LARGE",
      "Multipart part size is invalid",
      413
    );
  }
  const body = request.body;
  // Pass the original fixed-length request stream to R2. Wrapping it in a
  // TransformStream discards the runtime's known-length metadata and makes
  // R2 reject otherwise-valid multipart parts in production.
  const result = yield* Effect.result(
    Effect.tryPromise(() =>
      env.BUCKET.resumeMultipartUpload(key, uploadId).uploadPart(
        partNumber,
        body
      )
    )
  );
  if (Result.isFailure(result)) {
    const error = result.failure.cause;
    if (error instanceof ObjectWriteBlockedError) {
      return signedUrlError(
        requestId,
        "CONFLICT",
        "Object writes are blocked",
        409
      );
    }
    yield* Effect.logError("[core-worker] multipart part upload failed", {
      error: errorMessage(error),
      partNumber,
    });
    return signedUrlError(
      requestId,
      "INTERNAL",
      "Multipart upload failed",
      500,
      true
    );
  }
  const uploaded = result.success;
  const headers = new Headers({ ETag: uploaded.etag });
  allowAnyOriginForSignedUrl(headers);
  return new Response(null, { status: 204, headers });
});

const buildCacheKey = (request: Request): Request => {
  const url = new URL(request.url);
  const cacheUrl = new URL(url.origin + url.pathname);
  const contentType = url.searchParams.get("ct");
  const contentDisposition = url.searchParams.get("cd");
  if (contentType) {
    cacheUrl.searchParams.set("ct", contentType);
  }
  if (contentDisposition) {
    cacheUrl.searchParams.set("cd", contentDisposition);
  }
  return new Request(cacheUrl.toString(), {
    method: "GET",
    headers: { accept: request.headers.get("accept") ?? "*/*" },
  });
};

/** The edge cache lookup, with the conditions the Cache API answers itself. */
const cacheLookup = (cacheKey: Request, headers: Headers): Request => {
  const lookup = new Request(cacheKey);
  for (const name of ["range", "if-none-match", "if-modified-since"]) {
    const value = headers.get(name);
    if (value) {
      lookup.headers.set(name, value);
    }
  }
  return lookup;
};

/** R2 refuses a range that starts past the object's end (10039). */
const isUnsatisfiableRange = (error: unknown): boolean =>
  /\b10039\b|range not satisfiable/iu.test(errorMessage(error));

const unsatisfiableRange = (size: number): Response =>
  new Response(null, {
    status: 416,
    headers: { "Content-Range": `bytes */${String(size)}` },
  });

/**
 * A GET whose `If-None-Match` or `If-Modified-Since` held answers 304;
 * a failed `If-Match` or `If-Unmodified-Since` answers 412 (RFC 9110).
 */
const failedPreconditionStatus = (headers: Headers): 304 | 412 =>
  headers.has("if-none-match") || headers.has("if-modified-since") ? 304 : 412;

/** The bytes R2 returned for a range, clamped to the object. */
const servedRange = (
  range: R2Range,
  size: number
): { length: number; start: number } => {
  // R2 sets every field, the unused ones to undefined.
  const { length, offset, suffix } = range as {
    length?: number;
    offset?: number;
    suffix?: number;
  };
  if (suffix !== undefined) {
    const suffixLength = Math.min(suffix, size);
    return { length: suffixLength, start: size - suffixLength };
  }
  const start = offset ?? 0;
  return { length: Math.min(length ?? size - start, size - start), start };
};

/**
 * A stored file whose type a browser runs scripts in (HTML, XHTML, SVG and
 * other XML) gets an opaque origin with no scripts and nothing loaded when it
 * is opened from its signed link, so it can never act as the files origin.
 * Images keep rendering in `<img>`, which ignores this header.
 */
const ACTIVE_CONTENT_SECURITY_POLICY =
  "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:";

const isScriptableContentType = (contentType: string): boolean => {
  const base = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  return (
    base === "text/html" ||
    base === "text/xml" ||
    base === "text/xsl" ||
    base === "application/xml" ||
    base.endsWith("+xml")
  );
};

/**
 * Sandboxes a scriptable response that carries no policy of its own. Edge
 * copies cached before the sandbox existed keep the headers they were stored
 * with, so cache hits pass through here too.
 */
const sandboxActiveContent = (headers: Headers): void => {
  if (
    !headers.has("Content-Security-Policy") &&
    isScriptableContentType(headers.get("Content-Type") ?? "")
  ) {
    headers.set("Content-Security-Policy", ACTIVE_CONTENT_SECURITY_POLICY);
  }
};

const applyObjectHeaders = (
  headers: Headers,
  request: Request,
  key: string,
  objectHttpMetadata: R2HTTPMetadata | undefined,
  httpEtag: string,
  contentLength: number | null
): void => {
  const url = new URL(request.url);
  headers.set("Cache-Control", FILES_PRIVATE_CACHE_CONTROL);
  headers.set("ETag", httpEtag);
  headers.set("Accept-Ranges", "bytes");
  headers.set("X-Content-Type-Options", "nosniff");
  if (contentLength !== null) {
    headers.set("Content-Length", String(contentLength));
  }
  const contentType =
    url.searchParams.get("ct") ||
    objectHttpMetadata?.contentType ||
    "application/octet-stream";
  headers.set("Content-Type", contentType);
  const contentDisposition =
    url.searchParams.get("cd") || objectHttpMetadata?.contentDisposition;
  if (contentDisposition) {
    headers.set("Content-Disposition", contentDisposition);
  }
  if (parseCardObjectKey(key).role === PAGE_ARCHIVE_ROLE) {
    headers.set(
      "Content-Security-Policy",
      PAGE_ARCHIVE_CONTENT_SECURITY_POLICY
    );
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
  } else if (isScriptableContentType(contentType)) {
    headers.set("Content-Security-Policy", ACTIVE_CONTENT_SECURITY_POLICY);
  }
  allowAnyOriginForSignedUrl(headers);
};

const serve = Effect.fnUntraced(function* (
  request: Request,
  bindings: CoreEnv,
  ctx: ExecutionContext
) {
  const requestMethod = request.method.toUpperCase();
  const url = new URL(request.url);

  const apiResponse = yield* fromPromise(() =>
    handleApiProxyRequest(request, bindings, ctx, {
      cache: caches.default,
      rateLimit: (apiRequest, authorize) =>
        applyEdgeRateLimit(apiRequest, bindings, authorize),
    })
  );
  if (apiResponse) {
    return apiResponse;
  }
  if (bindings.API_PUBLIC_HOST && url.hostname === bindings.API_PUBLIC_HOST) {
    return yield* Effect.promise(() =>
      // biome-ignore lint/plugin/no-promise-code: Workers must pass the original request through to the public host origin.
      fetch(request)
    );
  }

  if (requestMethod === "OPTIONS") {
    return corsPreflight();
  }

  if (url.pathname === "/__health") {
    if (requestMethod !== "GET" && requestMethod !== "HEAD") {
      return new Response(null, { status: 405 });
    }
    return json({ ok: true });
  }

  if (isSiteIconPath(url.pathname)) {
    if (requestMethod !== "GET" && requestMethod !== "HEAD") {
      return new Response(null, { status: 405 });
    }
    return yield* handleSiteIconRequest(request, {
      bucket: bindings.BUCKET,
      cache: caches.default,
      // The deployed Worker has the backend's bindings too (`Env`).
      local: isLocalDevWorker(bindings as Partial<Env>),
      waitUntil: (promise) => ctx.waitUntil(promise),
    });
  }

  if (!bindings.OBJECT_GATES) {
    return json({ error: "object_gate_not_configured" }, 503);
  }
  const env = gatedEnv(bindings);

  if (url.pathname.startsWith(`${FILES_MULTIPART_PART_PATH}/`)) {
    if (requestMethod !== "PUT") {
      return methodNotAllowed(request, "PUT");
    }
    return yield* handleMultipartPart(request, env, url);
  }

  if (url.pathname.startsWith(`${FILES_UPLOAD_PATH}/`)) {
    if (requestMethod !== "PUT") {
      return methodNotAllowed(request, "PUT");
    }
    return yield* handleSignedUpload(request, env, url, ctx);
  }

  if (url.pathname.startsWith(`${FILES_IMAGE_SOURCE_PATH}/`)) {
    if (requestMethod !== "GET" && requestMethod !== "HEAD") {
      return new Response(null, { status: 405 });
    }
    return yield* fromPromise(() =>
      handleImageSourceRequest(request, env, url)
    );
  }

  if (url.pathname.startsWith(`${FILES_IMAGE_PATH}/`)) {
    if (requestMethod !== "GET" && requestMethod !== "HEAD") {
      return new Response(null, { status: 405 });
    }
    const imageReads = cachedFileReads(ctx);
    if (imageReads && requestMethod === "GET") {
      const refused = yield* imageRequestRefusal(env, url);
      return refused === null
        ? yield* fromPromise(() => imageReads.fetch(request))
        : new Response(null, {
            status: refused,
            headers: { "Cache-Control": "no-store" },
          });
    }
    return yield* fromPromise(() =>
      handleImageRequest(request, env, fetch, undefined, ctx)
    );
  }

  if (url.pathname.startsWith(`${FILES_PREPARED_PATH}/`)) {
    if (requestMethod !== "GET") {
      return new Response(null, { status: 405 });
    }
    const prepared = preparedTextOf(url);
    if (!prepared) {
      return noStore(404);
    }
    const refused = yield* signedObjectRefusal(env, url, prepared.key);
    if (refused) {
      return refused;
    }
    const preparedReads = cachedFileReads(ctx);
    return preparedReads
      ? yield* fromPromise(() => preparedReads.fetch(request))
      : yield* preparedTextResponse(env, prepared);
  }

  if (requestMethod !== "GET" && requestMethod !== "HEAD") {
    return new Response(null, { status: 405 });
  }

  const key = decodeObjectKey(url.pathname);
  if (!key || key.includes("\0")) {
    return new Response(null, { status: 404 });
  }

  const refusal = yield* signedObjectRefusal(env, url, key);
  if (refusal) {
    return refusal;
  }

  // A whole-file GET goes through the cached entrypoint (fileCache.ts); a
  // HEAD, a range or an export is served here, uncached by Workers Cache.
  const fileReads = cachedFileReads(ctx);
  if (fileReads && isCachedObjectRead(request, key)) {
    return yield* fromPromise(() => fileReads.fetch(request));
  }
  return yield* serveObject(request, env, ctx, key);
});

/** The refusal for a file URL whose signature doesn't hold, or null. */
const signedObjectRefusal = Effect.fnUntraced(function* (
  env: CoreEnv,
  url: URL,
  key: string
) {
  const verification = yield* signedFileCheck(
    readSecret(env, settings.filesSigningSecret) ?? "",
    {
      key,
      exp: url.searchParams.get("exp"),
      sig: url.searchParams.get("sig"),
      ct: url.searchParams.get("ct"),
      cd: url.searchParams.get("cd"),
    }
  );
  return verification.ok
    ? null
    : new Response(null, {
        status: verification.status,
        headers: { "Cache-Control": "no-store" },
      });
});

interface CachedFileReads {
  fetch: (request: Request) => Promise<Response>;
}

/** The `FileReads` entrypoint, when this invocation can reach it. */
const cachedFileReads = (ctx: ExecutionContext): CachedFileReads | null => {
  const reads = (ctx as { exports?: { FileReads?: CachedFileReads } }).exports
    ?.FileReads;
  return reads && typeof reads.fetch === "function" ? reads : null;
};

const EXPORT_KEY_ROOTS = FILES_KEY_PREFIXES.map(filesExportKeyRoot);

/** Headers that make a GET partial or conditional. */
const PARTIAL_OR_CONDITIONAL = [
  "range",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "if-unmodified-since",
];

/**
 * Whole-file, unconditional GETs of card files. Exports are large and read
 * once; ranges, conditional GETs and HEADs stay on the direct path, which
 * answers them from R2 itself (206, 304, 412). `FileReads` drops those
 * headers, so on a Workers Cache miss, or where Workers Cache is off (local
 * dev), it would answer a revalidation with the whole file.
 */
const isCachedObjectRead = (request: Request, key: string): boolean =>
  request.method.toUpperCase() === "GET" &&
  !PARTIAL_OR_CONDITIONAL.some((name) => request.headers.has(name)) &&
  !EXPORT_KEY_ROOTS.some((root) => key.startsWith(root));

/**
 * Whether the object is frozen for deletion, and R2's answer, asked at the
 * same time: a frozen object's read is thrown away unread.
 */
const frozenAnd = <A>(
  env: CoreEnv,
  key: string,
  read: Effect.Effect<A>
): Effect.Effect<readonly [boolean, A]> =>
  Effect.all([fromPromise(() => objectIsFrozen(env, key)), read], {
    concurrency: 2,
  });

const cancelBody = (object: R2Object | R2ObjectBody | null) =>
  object && "body" in object
    ? fromPromise(() => object.body.cancel())
    : Effect.void;

/** A signed file, served from R2 with this data center's edge copy in front. */
const serveObject = Effect.fnUntraced(function* (
  request: Request,
  env: CoreEnv,
  ctx: ExecutionContext,
  key: string
) {
  const requestMethod = request.method.toUpperCase();
  const isHead = requestMethod === "HEAD";
  const ranged = !isHead && request.headers.has("range");

  // The edge copy is keyed by path, so it outlives a deleted or replaced
  // object while a signed link is still valid. A head (one class B read,
  // no body) checks it still holds the stored object, asked together with
  // the deletion gate. The Cache API answers the request's Range and
  // If-None-Match itself (206, 304).
  if (!isHead) {
    const cacheKey = buildCacheKey(request);
    const cached = yield* fromPromise(() =>
      caches.default.match(cacheLookup(cacheKey, request.headers))
    );
    if (cached) {
      const [frozen, current] = yield* frozenAnd(
        env,
        key,
        fromPromise(() => env.BUCKET.head(key))
      );
      if (
        !frozen &&
        current &&
        current.httpEtag === cached.headers.get("ETag")
      ) {
        const headers = new Headers(cached.headers);
        headers.set("Cache-Control", FILES_PRIVATE_CACHE_CONTROL);
        allowAnyOriginForSignedUrl(headers);
        sandboxActiveContent(headers);
        return new Response(cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers,
        });
      }
      yield* fromPromise(() => cached.body?.cancel());
      if (frozen) {
        return new Response(null, { status: 404 });
      }
      if (!current) {
        ctx.waitUntil(caches.default.delete(cacheKey));
        return new Response(null, { status: 404 });
      }
    }
  }

  const [frozen, read] = yield* frozenAnd(
    env,
    key,
    Effect.result(
      Effect.tryPromise(() =>
        env.BUCKET.get(key, {
          onlyIf: request.headers,
          ...(ranged ? { range: request.headers } : {}),
        })
      )
    )
  );
  if (frozen) {
    if (Result.isSuccess(read)) {
      yield* cancelBody(read.success);
    }
    return new Response(null, { status: 404 });
  }
  if (Result.isFailure(read)) {
    const error = read.failure.cause;
    if (!(ranged && isUnsatisfiableRange(error))) {
      return yield* Effect.die(error);
    }
    const meta = yield* fromPromise(() => env.BUCKET.head(key));
    return meta
      ? unsatisfiableRange(meta.size)
      : new Response(null, { status: 404 });
  }
  const object = read.success;
  if (!object) {
    return new Response(null, { status: 404 });
  }

  const headers = new Headers();
  if (!("body" in object)) {
    applyObjectHeaders(
      headers,
      request,
      key,
      object.httpMetadata,
      object.httpEtag,
      null
    );
    return new Response(null, {
      status: failedPreconditionStatus(request.headers),
      headers,
    });
  }

  const range = ranged ? object.range : undefined;
  if (range) {
    const { length, start } = servedRange(range, object.size);
    if (length <= 0) {
      yield* fromPromise(() => object.body.cancel());
      return unsatisfiableRange(object.size);
    }
    applyObjectHeaders(
      headers,
      request,
      key,
      object.httpMetadata,
      object.httpEtag,
      length
    );
    headers.set(
      "Content-Range",
      `bytes ${String(start)}-${String(start + length - 1)}/${String(object.size)}`
    );
    return new Response(object.body, { status: 206, headers });
  }

  applyObjectHeaders(
    headers,
    request,
    key,
    object.httpMetadata,
    object.httpEtag,
    object.size
  );
  if (isHead) {
    yield* fromPromise(() => object.body.cancel());
    return new Response(null, { status: 200, headers });
  }
  // The edge cannot keep it, and an unread second branch of the stream
  // would only buffer what the client has already read.
  if (object.size > EDGE_CACHE_MAX_BYTES) {
    return new Response(object.body, { headers });
  }

  const [clientBody, edgeBody] = object.body.tee();
  const edgeHeaders = new Headers(headers);
  edgeHeaders.set("Cache-Control", FILES_EDGE_CACHE_CONTROL);
  ctx.waitUntil(
    caches.default.put(
      buildCacheKey(request),
      new Response(edgeBody, { status: 200, headers: edgeHeaders })
    )
  );
  return new Response(clientBody, { headers });
});

const preparedTextResponse = Effect.fnUntraced(function* (
  env: CoreEnv,
  wanted: PreparedTextRead
) {
  const response = yield* readPreparedText(env, wanted);
  if (response.ok) {
    allowAnyOriginForSignedUrl(response.headers);
  }
  return response;
});

/** Longest a cached copy lives: the signed link's own lifetime, at most. */
const cachedLifetimeSeconds = (url: URL, nowSeconds: number): number => {
  const expiresAt = Number(url.searchParams.get("exp"));
  const left = Number.isFinite(expiresAt) ? expiresAt - nowSeconds : 0;
  return Math.max(0, Math.min(left, FILES_CACHE_MAX_AGE_SECONDS));
};

const noStore = (code: number): Response =>
  new Response(null, {
    status: code,
    headers: { "Cache-Control": "no-store" },
  });

/**
 * Marks a `FileReads` answer for Workers Cache: a 200 is kept, tagged with
 * its object, for no longer than its link is valid; anything else is not.
 * Browsers still see the `private` Cache-Control the answer carries.
 */
const forWorkersCache = Effect.fnUntraced(function* (
  response: Response,
  url: URL,
  key: string,
  vary?: string
) {
  const lifetime = cachedLifetimeSeconds(url, yield* nowInSeconds);
  const headers = new Headers(response.headers);
  if (response.status !== 200 || lifetime <= 0) {
    headers.set("Cache-Control", "no-store");
  } else {
    headers.set(
      "Cloudflare-CDN-Cache-Control",
      `public, max-age=${String(lifetime)}`
    );
    headers.set("Cache-Tag", yield* fileCacheTag(key));
    if (vary) {
      headers.set("Vary", vary);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});

/**
 * One `FileReads` request: a whole signed file or thumbnail, read fresh from
 * R2 on a Workers Cache miss. Conditional headers are left to the cache,
 * which answers them from the full copy it keeps.
 */
const serveCachedRead = Effect.fnUntraced(function* (
  incoming: Request,
  env: CoreEnv,
  ctx: ExecutionContext
) {
  const url = new URL(incoming.url);
  if (incoming.method.toUpperCase() !== "GET") {
    return noStore(405);
  }
  const headers = new Headers(incoming.headers);
  for (const name of PARTIAL_OR_CONDITIONAL) {
    headers.delete(name);
  }
  const request = new Request(incoming.url, { method: "GET", headers });

  if (url.pathname.startsWith(`${FILES_IMAGE_PATH}/`)) {
    const imageKey = parseFilesImagePath(url.pathname)?.key;
    if (!imageKey) {
      return noStore(404);
    }
    const image = yield* fromPromise(() =>
      handleImageRequest(request, env, fetch, undefined, ctx, null)
    );
    return yield* forWorkersCache(image, url, imageKey, "Accept");
  }

  if (url.pathname.startsWith(`${FILES_PREPARED_PATH}/`)) {
    const prepared = preparedTextOf(url);
    if (!prepared) {
      return noStore(404);
    }
    const refused = yield* signedObjectRefusal(env, url, prepared.key);
    return (
      refused ??
      (yield* forWorkersCache(
        yield* preparedTextResponse(env, prepared),
        url,
        prepared.key
      ))
    );
  }

  const key = decodeObjectKey(url.pathname);
  if (!key || key.includes("\0")) {
    return noStore(404);
  }
  const refusal = yield* signedObjectRefusal(env, url, key);
  if (refusal) {
    return refusal;
  }
  const [frozen, object] = yield* frozenAnd(
    env,
    key,
    fromPromise(() => env.BUCKET.get(key))
  );
  if (frozen || !object) {
    yield* cancelBody(object);
    return noStore(404);
  }
  const responseHeaders = new Headers();
  applyObjectHeaders(
    responseHeaders,
    request,
    key,
    object.httpMetadata,
    object.httpEtag,
    object.size
  );
  const response = new Response(object.body, { headers: responseHeaders });
  return object.size > EDGE_CACHE_MAX_BYTES
    ? response
    : yield* forWorkersCache(response, url, key);
});

setFileReadsLookup(
  () => (exports as unknown as { FileReads?: unknown } | null)?.FileReads
);

/**
 * Signed file and thumbnail GETs with Workers Cache in front (wrangler.jsonc
 * `exports`): a hit never runs this. Only this Worker reaches it, through
 * `ctx.exports` after the default entrypoint checked the link's signature.
 * `purge` drops cached copies by tag, which only works from here.
 */
export class FileReads extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    return runEntryPoint(
      { ctx: this.ctx, env: this.env },
      serveCachedRead(request, gatedEnv(this.env), this.ctx)
    );
  }

  purge(tags: string[]): Promise<void> {
    const ctx = this.ctx;
    return runEntryPoint(
      { ctx: this.ctx, env: this.env },
      Effect.gen(function* () {
        const purger = ctx.cache ?? cache;
        const result = yield* fromPromise(() => purger.purge({ tags }));
        if (!result.success) {
          return yield* Effect.die(
            new Error(
              `cache_purge_failed: ${result.errors.map((error) => error.message).join("; ")}`
            )
          );
        }
      })
    );
  }
}

/** What an op is sent over `CORE`: its params and who its AI calls count against. */
type CoreOpParams<Op extends FilesOp> = FilesOpParams<Op> &
  FilesAiUsageAttribution;

/**
 * The backend's file and AI ops (src/backend/background/core.ts), over the
 * `CORE` self-binding: a fresh invocation, so heavy work never runs on a
 * vault Durable Object's thread. Never on the internet. A failure throws
 * `FilesOpError`, whose code, retryable flag and AI facts cross RPC.
 */
export class CoreOps extends WorkerEntrypoint<Env> {
  capabilities(
    params: CoreOpParams<"capabilities">
  ): Promise<FilesOpResult<"capabilities">> {
    return this.#run("capabilities", params);
  }

  abortMultipart(
    params: CoreOpParams<"abort-multipart">
  ): Promise<FilesOpResult<"abort-multipart">> {
    return this.#run("abort-multipart", params);
  }

  checkLink(
    params: CoreOpParams<"check-link">
  ): Promise<FilesOpResult<"check-link">> {
    return this.#run("check-link", params);
  }

  completeMultipart(
    params: CoreOpParams<"complete-multipart">
  ): Promise<FilesOpResult<"complete-multipart">> {
    return this.#run("complete-multipart", params);
  }

  createMultipart(
    params: CoreOpParams<"create-multipart">
  ): Promise<FilesOpResult<"create-multipart">> {
    return this.#run("create-multipart", params);
  }

  deleteObject(
    params: CoreOpParams<"delete-object">
  ): Promise<FilesOpResult<"delete-object">> {
    return this.#run("delete-object", params);
  }

  deleteObjects(
    params: CoreOpParams<"delete-objects">
  ): Promise<FilesOpResult<"delete-objects">> {
    return this.#run("delete-objects", params);
  }

  embedUpsert(
    params: CoreOpParams<"embed-upsert">
  ): Promise<FilesOpResult<"embed-upsert">> {
    return this.#run("embed-upsert", params);
  }

  extractImageText(
    params: CoreOpParams<"extract-image-text">
  ): Promise<FilesOpResult<"extract-image-text">> {
    return this.#run("extract-image-text", params);
  }

  finalizeImageUpload(
    params: CoreOpParams<"finalize-image-upload">
  ): Promise<FilesOpResult<"finalize-image-upload">> {
    return this.#run("finalize-image-upload", params);
  }

  finalizeUpload(
    params: CoreOpParams<"finalize-upload">
  ): Promise<FilesOpResult<"finalize-upload">> {
    return this.#run("finalize-upload", params);
  }

  inspect(params: CoreOpParams<"inspect">): Promise<FilesOpResult<"inspect">> {
    return this.#run("inspect", params);
  }

  scoreRelevance(
    params: CoreOpParams<"score-relevance">
  ): Promise<FilesOpResult<"score-relevance">> {
    return this.#run("score-relevance", params);
  }

  storeLinkedPdf(
    params: CoreOpParams<"store-linked-pdf">
  ): Promise<FilesOpResult<"store-linked-pdf">> {
    return this.#run("store-linked-pdf", params);
  }

  storeOnboardingFiles(
    params: CoreOpParams<"store-onboarding-files">
  ): Promise<FilesOpResult<"store-onboarding-files">> {
    return this.#run("store-onboarding-files", params);
  }

  vectorDelete(
    params: CoreOpParams<"vector-delete">
  ): Promise<FilesOpResult<"vector-delete">> {
    return this.#run("vector-delete", params);
  }

  vectorQuery(
    params: CoreOpParams<"vector-query">
  ): Promise<FilesOpResult<"vector-query">> {
    return this.#run("vector-query", params);
  }

  vectorSimilar(
    params: CoreOpParams<"vector-similar">
  ): Promise<FilesOpResult<"vector-similar">> {
    return this.#run("vector-similar", params);
  }

  /** Answers at once; the run goes on in this invocation. */
  runCard(run: QuickCardRun): void {
    takeIsolateStart();
    const env = gatedEnv(this.env) as unknown as BackgroundEnv;
    this.ctx.waitUntil(runInWorkflow(env, runQuickCard(env, run)));
  }

  #run<Op extends FilesOp>(
    op: Op,
    params: CoreOpParams<Op>
  ): Promise<FilesOpResult<Op>> {
    takeIsolateStart();
    return runOp(gatedEnv(this.env), op, params, {
      ctx: this.ctx,
      origin: readText(this.env, settings.filesBase),
    });
  }
}

/**
 * The web app's server renders (apps/web `BACKEND`): a page's `/v1`
 * reads go straight to the backend in this Worker, which checks the
 * visitor's session token as it checks any other. The public edge's work
 * (body limits, the documents cache, security headers for browsers) is for
 * the internet; only teak-frontend reaches this entrypoint. Anything else it is
 * sent goes through the public path as before.
 */
export class WebReads extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const upstreamPath = upstreamPathFor(url.pathname);
    if (
      (method === "GET" || method === "HEAD") &&
      upstreamPath?.startsWith("/v1/")
    ) {
      const { ctx, env } = this;
      const backend = backendEdge(env, ctx);
      const target = `${IN_WORKER_BACKEND_ORIGIN}${upstreamPath}${url.search}`;
      const coldStart = takeIsolateStart();
      return runEntryPoint(
        { ctx, env },
        timedRequest(
          { coldStart, ctx, env, request },
          Effect.gen(function* () {
            const response = yield* fromPromise(() =>
              backend.fetch(
                new Request(target, { headers: request.headers, method })
              )
            );
            if (isServerFault(request, response)) {
              yield* fromPromise(() =>
                reportServerErrorResponse(env, ctx, request, response)
              );
            }
            return response;
          })
        ).pipe(
          Effect.annotateLogs({
            "http.method": method,
            "http.path": url.pathname,
          })
        )
      );
    }
    return coreWorker.fetch(
      request as Parameters<typeof coreWorker.fetch>[0],
      this.env,
      this.ctx
    );
  }
}

// Each handler is one Effect boundary (`runEntryPoint`): it runs one Effect
// with the invocation's binding services and observability, reports a
// failure or defect once, and rejects with the original error so Workers
// logs it and retries what it retries (a queue batch).
const coreWorker = {
  fetch: (request, env, ctx) => {
    const coldStart = takeIsolateStart();
    return runEntryPoint(
      { ctx, env },
      timedRequest(
        { coldStart, ctx, env, request },
        Effect.gen(function* () {
          const response = yield* serve(
            request,
            { ...env, BACKEND: backendEdge(env, ctx) },
            ctx
          );
          if (isServerFault(request, response)) {
            yield* fromPromise(() =>
              reportServerErrorResponse(env, ctx, request, response)
            );
          }
          return response;
        })
      ).pipe(
        Effect.annotateLogs({
          "http.method": request.method.toUpperCase(),
          "http.path": new URL(request.url).pathname,
        })
      )
    );
  },
  queue: (batch, env, ctx) =>
    runEntryPoint(
      { ctx, env },
      Effect.suspend(
        (): Effect.Effect<void, never, Bindings | TeakConfig> =>
          handleQueueBatch(batch, gatedEnv(env), ctx)
      ).pipe(
        Effect.annotateLogs({ queue: batch.queue }),
        Effect.withSpan("queue")
      )
    ),
  scheduled: (controller, env, ctx) =>
    runEntryPoint(
      { ctx, env },
      runCrons(env, controller.scheduledTime, ctx).pipe(
        Effect.annotateLogs({ cron: controller.cron }),
        Effect.withSpan("scheduled")
      )
    ),
  email: (message, env, ctx) => {
    const store: Deps["putObject"] = (key, body, contentType) =>
      storeObject(env, { body, contentType, key }).pipe(
        Effect.asVoid,
        Effect.mapError((failed) => failed.cause)
      );
    return runEntryPoint(
      { ctx, env },
      emailDelivery(
        message,
        {
          INBOUND_EMAIL_DOMAIN: env.INBOUND_EMAIL_DOMAIN,
          MAX_BODY_BYTES: env.MAX_BODY_BYTES,
          BACKEND_INBOUND: backendInbound(env),
        },
        emailDeps(store)
      )
    );
  },
} satisfies ExportedHandler<Env>;

// Every module has loaded: stacks again (src/startup/quietDefinitions.ts).
restoreStackTraces();

export default coreWorker;
