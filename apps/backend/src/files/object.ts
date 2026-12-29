import {
  FILES_EDGE_CACHE_CONTROL,
  FILES_KEY_PREFIXES,
  FILES_PRIVATE_CACHE_CONTROL,
  filesExportKeyRoot,
} from "@teak/shared/files/storage";
import { Effect, Result } from "effect";
import { fromPromise } from "../boundary/entry";
import { errorMessage } from "../errors";
import type { CoreEnv } from "../index";
import {
  allowAnyOriginForSignedUrl,
  applyObjectHeaders,
  cancelBody,
  EDGE_CACHE_MAX_BYTES,
  frozenAnd,
  PARTIAL_OR_CONDITIONAL,
  sandboxActiveContent,
} from "./responses";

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

const EXPORT_KEY_ROOTS = FILES_KEY_PREFIXES.map(filesExportKeyRoot);

/**
 * How `FileReads` can answer a GET of a card's file, or null. Exports are
 * large and read once. Conditional GETs (`If-Range` too) and HEADs stay on the
 * direct path: `FileReads` drops those headers, so on a cache miss it would
 * answer a revalidation with the whole file.
 */
export const cachedObjectRead = (
  request: Request,
  key: string
): "range" | "whole" | null => {
  if (
    request.method.toUpperCase() !== "GET" ||
    EXPORT_KEY_ROOTS.some((root) => key.startsWith(root)) ||
    request.headers.has("if-range") ||
    PARTIAL_OR_CONDITIONAL.some(
      (name) => name !== "range" && request.headers.has(name)
    )
  ) {
    return null;
  }
  return request.headers.has("range") ? "range" : "whole";
};

/** A signed file, served from R2 with this data center's edge copy in front. */
export const serveObject = Effect.fnUntraced(function* (
  request: Request,
  env: CoreEnv,
  ctx: ExecutionContext,
  key: string
) {
  const requestMethod = request.method.toUpperCase();
  const isHead = requestMethod === "HEAD";
  const ranged = !isHead && request.headers.has("range");

  // The edge copy is keyed by path, so it outlives a deleted or replaced object
  // while a signed link is still valid. A head (one class B read) checks it
  // still holds the stored object. The Cache API answers Range and
  // If-None-Match itself.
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
