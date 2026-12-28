import {
  FILES_IMAGE_PATH,
  FILES_IMAGE_SOURCE_PATH,
} from "@teak/shared/files/images";
import { FILES_PREPARED_PATH } from "@teak/shared/text/preparedText";
import { Effect } from "effect";
import { isLocalDevWorker } from "../backend/devSeed/packs";
import { fromPromise } from "../boundary/entry";
import { gatedEnv } from "../deletionGate/deletionGate";
import {
  handleImageRequest,
  handleImageSourceRequest,
  imageRequestRefusal,
} from "../images/imageTransform";
import { handleSiteIconRequest, isSiteIconPath } from "../images/siteIcons";
import type { CoreEnv, Env } from "../index";
import { preparedTextOf } from "../preparedText/read";
import { FILES_MULTIPART_PART_PATH, FILES_UPLOAD_PATH } from "../protocol";
import { handleSignedUpload } from "../storage/upload";
import { handleMultipartPart } from "./multipartPart";
import { isCachedObjectRead, serveObject } from "./object";
import {
  allowAnyOriginForSignedUrl,
  corsPreflight,
  decodeObjectKey,
  json,
  methodNotAllowed,
  noStore,
  preparedTextResponse,
  signedObjectRefusal,
} from "./responses";

interface CachedFileReads {
  fetch: (request: Request) => Promise<Response>;
}

/** The `FileReads` entrypoint, when this invocation can reach it. */
const cachedFileReads = (ctx: ExecutionContext): CachedFileReads | null => {
  const reads = (ctx as { exports?: { FileReads?: CachedFileReads } }).exports
    ?.FileReads;
  return reads && typeof reads.fetch === "function" ? reads : null;
};

const imageAnswer = Effect.fnUntraced(function* (
  request: Request,
  env: CoreEnv,
  url: URL,
  ctx: ExecutionContext
) {
  const reads = cachedFileReads(ctx);
  if (reads && request.method.toUpperCase() === "GET") {
    const refused = yield* imageRequestRefusal(env, url);
    return refused === null
      ? yield* fromPromise(() => reads.fetch(request))
      : new Response(null, {
          status: refused,
          headers: { "Cache-Control": "no-store" },
        });
  }
  return yield* fromPromise(() =>
    handleImageRequest(request, env, fetch, undefined, ctx)
  );
});

/**
 * The files origin: signed uploads and downloads, thumbnails, prepared text
 * and site icons. Everything here but the health check and the icons needs a
 * signed link.
 */
export const serveFiles = Effect.fnUntraced(function* (
  request: Request,
  bindings: CoreEnv,
  url: URL,
  ctx: ExecutionContext
) {
  const requestMethod = request.method.toUpperCase();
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
    // The web app reads a resized picture to copy it, when a card has no
    // original. Said out here, so a copy cached without it says it too.
    const image = yield* imageAnswer(request, env, url, ctx);
    const answer = new Response(image.body, image);
    allowAnyOriginForSignedUrl(answer.headers);
    return answer;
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
