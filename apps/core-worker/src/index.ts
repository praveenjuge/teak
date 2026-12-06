import { WorkerEntrypoint } from "cloudflare:workers";
import {
  backendEdge,
  backendInbound,
  handleSweepBatch,
  runBackgroundCrons,
} from "./backend";
import type { Env as BackendEnv } from "./backend/env";
import {
  gatedEnv,
  ObjectWriteBlockedError,
  objectIsFrozen,
} from "./deletionGate";

export { UserVault } from "./backend";
export { ObjectDeletionGate } from "./deletionGate";
export { LinkFetcher, MediaRenderer } from "./media/mediaRenderer";
export {
  CardProcessingWorkflow,
  ExportWorkflow,
  ImportWorkflow,
} from "./workflows/entrypoints";

import {
  FILES_EDGE_CACHE_CONTROL,
  FILES_IMAGE_PATH,
  FILES_IMAGE_SOURCE_PATH,
  FILES_MULTIPART_PART_PATH,
  FILES_PRIVATE_CACHE_CONTROL,
  FILES_UPLOAD_PATH,
  type FilesErrorCode,
  type FilesOpRequest,
  filesErrorEnvelope,
  multipartPartLimit,
  PAGE_ARCHIVE_ROLE,
  parseCardObjectKey,
  SIGNED_REQUEST_HEADERS,
  verifyMultipartPartUrl,
} from "@teak/files-protocol";
import { BACKEND_TICK } from "@teak/shared/cronSchedules";
import { PAGE_ARCHIVE_CONTENT_SECURITY_POLICY } from "./archive/inline";
import { handleApiProxyRequest } from "./edge/apiProxy";
import {
  applyEdgeRateLimit,
  type EdgeRateLimitEnv,
} from "./edge/edgeRateLimit";
import { emailDeps, handleEmail } from "./email";
import type { Deps, InboundEmailEnv } from "./email/types";
import { errorMessage } from "./errors";
import {
  handleImageRequest,
  handleImageSourceRequest,
} from "./images/imageTransform";
import { parseSingleByteRange, verifySignedFileRequest } from "./lib";
import { type FilesOpAnswer, runFilesOp } from "./ops";
import { handleQueueBatch, queueRole } from "./queues";
import { handleScheduled } from "./scheduled/cron";
import { handleSignedUpload } from "./storage/upload";
import { reportUnhandledError } from "./telemetry";
import type { BackgroundEnv } from "./workflows/runtime";

// One Worker, two halves: the Core Worker's files, processing, email and edge
// (this folder), and the backend every account lives on (src/backend).
export type CoreEnv = BackgroundEnv & EdgeRateLimitEnv & InboundEmailEnv;
export type Env = CoreEnv & BackendEnv;

const decodeObjectKey = (pathname: string): string => {
  try {
    return decodeURIComponent(pathname.replace(/^\/+/, ""));
  } catch {
    return "";
  }
};

const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });

const requestIdOf = (request: Request): string =>
  request.headers.get(SIGNED_REQUEST_HEADERS.requestId) ?? crypto.randomUUID();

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

const handleMultipartPart = async (
  request: Request,
  env: CoreEnv,
  url: URL
): Promise<Response> => {
  const requestId = requestIdOf(request);
  const part = await verifyMultipartPartUrl(env.FILES_SIGNING_SECRET, url);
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
  try {
    // Pass the original fixed-length request stream to R2. Wrapping it in a
    // TransformStream discards the runtime's known-length metadata and makes
    // R2 reject otherwise-valid multipart parts in production.
    const uploaded = await env.BUCKET.resumeMultipartUpload(
      key,
      uploadId
    ).uploadPart(partNumber, request.body);
    const headers = new Headers({ ETag: uploaded.etag });
    allowAnyOriginForSignedUrl(headers);
    return new Response(null, { status: 204, headers });
  } catch (error) {
    if (error instanceof ObjectWriteBlockedError) {
      return signedUrlError(
        requestId,
        "CONFLICT",
        "Object writes are blocked",
        409
      );
    }
    console.error("[core-worker] multipart part upload failed", {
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
};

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

const etagMatches = (ifNoneMatch: string | null, httpEtag: string): boolean => {
  if (!ifNoneMatch) {
    return false;
  }
  if (ifNoneMatch.trim() === "*") {
    return true;
  }
  const normalize = (tag: string): string =>
    tag.trim().replace(/^W\//, "").replace(/^"|"$/g, "");
  return ifNoneMatch
    .split(",")
    .some((candidate) => normalize(candidate) === normalize(httpEtag));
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

const handler = {
  async fetch(request, bindings, ctx): Promise<Response> {
    const requestMethod = request.method.toUpperCase();
    const url = new URL(request.url);

    const apiResponse = await handleApiProxyRequest(request, bindings, ctx, {
      cache: caches.default,
      rateLimit: (apiRequest) => applyEdgeRateLimit(apiRequest, bindings, ctx),
    });
    if (apiResponse) {
      return apiResponse;
    }
    if (bindings.API_PUBLIC_HOST && url.hostname === bindings.API_PUBLIC_HOST) {
      return await fetch(request);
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

    if (!bindings.OBJECT_GATES) {
      return json({ error: "object_gate_not_configured" }, 503);
    }
    const env = gatedEnv(bindings);

    if (url.pathname.startsWith(`${FILES_MULTIPART_PART_PATH}/`)) {
      if (requestMethod !== "PUT") {
        return methodNotAllowed(request, "PUT");
      }
      return await handleMultipartPart(request, env, url);
    }

    if (url.pathname.startsWith(`${FILES_UPLOAD_PATH}/`)) {
      if (requestMethod !== "PUT") {
        return methodNotAllowed(request, "PUT");
      }
      return await handleSignedUpload(request, env, url);
    }

    if (url.pathname.startsWith(`${FILES_IMAGE_SOURCE_PATH}/`)) {
      if (requestMethod !== "GET" && requestMethod !== "HEAD") {
        return new Response(null, { status: 405 });
      }
      return await handleImageSourceRequest(request, env, url);
    }

    if (url.pathname.startsWith(`${FILES_IMAGE_PATH}/`)) {
      if (requestMethod !== "GET" && requestMethod !== "HEAD") {
        return new Response(null, { status: 405 });
      }
      return await handleImageRequest(request, env, fetch, undefined, ctx);
    }

    if (requestMethod !== "GET" && requestMethod !== "HEAD") {
      return new Response(null, { status: 405 });
    }

    const key = decodeObjectKey(url.pathname);
    if (!key || key.includes("\0")) {
      return new Response(null, { status: 404 });
    }

    const verification = await verifySignedFileRequest(
      env.FILES_SIGNING_SECRET,
      {
        key,
        exp: url.searchParams.get("exp"),
        sig: url.searchParams.get("sig"),
        ct: url.searchParams.get("ct"),
        cd: url.searchParams.get("cd"),
      },
      Math.floor(Date.now() / 1000)
    );
    if (!verification.ok) {
      return new Response(null, { status: verification.status });
    }

    if (await objectIsFrozen(env, key)) {
      return new Response(null, { status: 404 });
    }

    const parsedRange =
      requestMethod === "GET"
        ? parseSingleByteRange(request.headers.get("range"))
        : null;
    if (!parsedRange) {
      const isHead = requestMethod === "HEAD";
      const cacheKey = buildCacheKey(request);

      // The edge copy is keyed by path, so it outlives a deleted or replaced
      // object while a signed link is still valid. A head (one class B read,
      // no body) checks it still holds the stored object.
      const cached = isHead ? undefined : await caches.default.match(cacheKey);
      if (cached) {
        const cachedEtag = cached.headers.get("ETag");
        const current = await env.BUCKET.head(key);
        if (current && current.httpEtag === cachedEtag) {
          if (
            etagMatches(request.headers.get("if-none-match"), cachedEtag ?? "")
          ) {
            const notModifiedHeaders = new Headers(cached.headers);
            notModifiedHeaders.set(
              "Cache-Control",
              FILES_PRIVATE_CACHE_CONTROL
            );
            allowAnyOriginForSignedUrl(notModifiedHeaders);
            sandboxActiveContent(notModifiedHeaders);
            return new Response(null, {
              status: 304,
              headers: notModifiedHeaders,
            });
          }
          const headers = new Headers(cached.headers);
          headers.set("Cache-Control", FILES_PRIVATE_CACHE_CONTROL);
          sandboxActiveContent(headers);
          return new Response(cached.body, {
            status: cached.status,
            statusText: cached.statusText,
            headers,
          });
        }
        await cached.body?.cancel();
        if (!current) {
          ctx.waitUntil(caches.default.delete(cacheKey));
          return new Response(null, { status: 404 });
        }
        // Replaced under the same key: the read below caches the new object.
      }

      const object = await env.BUCKET.get(key);
      if (!object) {
        return new Response(null, { status: 404 });
      }

      if (etagMatches(request.headers.get("if-none-match"), object.httpEtag)) {
        await object.body.cancel();
        const notModifiedHeaders = new Headers();
        applyObjectHeaders(
          notModifiedHeaders,
          request,
          key,
          object.httpMetadata,
          object.httpEtag,
          null
        );
        return new Response(null, { status: 304, headers: notModifiedHeaders });
      }

      const headers = new Headers();
      applyObjectHeaders(
        headers,
        request,
        key,
        object.httpMetadata,
        object.httpEtag,
        object.size
      );

      if (isHead) {
        await object.body.cancel();
        return new Response(null, { status: 200, headers });
      }
      // The edge cannot keep it, and an unread second branch of the stream
      // would only buffer what the client has already read.
      if (object.size > EDGE_CACHE_MAX_BYTES) {
        return new Response(object.body, { headers });
      }

      const [clientBody, edgeBody] = object.body.tee();
      const response = new Response(clientBody, { headers });

      const edgeHeaders = new Headers(headers);
      edgeHeaders.set("Cache-Control", FILES_EDGE_CACHE_CONTROL);
      ctx.waitUntil(
        caches.default.put(
          cacheKey,
          new Response(edgeBody, { status: 200, headers: edgeHeaders })
        )
      );
      return response;
    }

    // Resolve the requested range against the true object size so the
    // Content-Range header is exact and out-of-bounds requests get a proper
    // 416 instead of relying on R2's clamping behavior.
    const meta = await env.BUCKET.head(key);
    if (!meta) {
      return new Response(null, { status: 404 });
    }
    const { size } = meta;

    let start: number;
    let length: number;
    if (parsedRange.kind === "offset") {
      start = parsedRange.offset;
      const rawEnd =
        parsedRange.length === undefined
          ? size - 1
          : Math.min(start + parsedRange.length - 1, size - 1);
      if (start >= size || rawEnd < start) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${size}` },
        });
      }
      length = rawEnd - start + 1;
    } else {
      length = Math.min(parsedRange.suffix, size);
      if (length <= 0) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${size}` },
        });
      }
      start = size - length;
    }

    const object = await env.BUCKET.get(key, {
      range: { offset: start, length },
    });
    if (!object) {
      return new Response(null, { status: 404 });
    }

    const headers = new Headers();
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
      `bytes ${start}-${start + length - 1}/${size}`
    );

    return new Response(object.body, { status: 206, headers });
  },
} satisfies ExportedHandler<CoreEnv>;

/**
 * A request the fetch handler can take in-process. Sent over the network, a
 * buffered body gets its Content-Length added on the way out; built here it
 * has none, and the upload route requires one.
 */
const inProcessRequest = (
  input: string,
  init?: RequestInit
): Parameters<typeof handler.fetch>[0] => {
  const headers = new Headers(init?.headers);
  const body = init?.body;
  if (body instanceof Uint8Array || body instanceof ArrayBuffer) {
    headers.set("content-length", String(body.byteLength));
  }
  return new Request(input, { ...init, headers }) as Parameters<
    typeof handler.fetch
  >[0];
};

/**
 * The backend's ops, uploads and file reads (src/backend/background/core.ts),
 * over the `CORE` self-binding: a fresh invocation, so heavy work never runs
 * on a vault Durable Object's thread. Never on the internet.
 */
export class CoreOps extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    return await handler.fetch(
      request as Parameters<typeof handler.fetch>[0],
      this.env,
      this.ctx
    );
  }

  async run(body: FilesOpRequest): Promise<FilesOpAnswer> {
    return await runFilesOp(
      gatedEnv(this.env),
      crypto.randomUUID(),
      body,
      this.env.FILES_BASE,
      this.ctx
    );
  }
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    try {
      return await handler.fetch(
        request,
        { ...env, BACKEND: backendEdge(env, ctx) },
        ctx
      );
    } catch (error) {
      await reportUnhandledError(env, ctx, error, request);
      throw error;
    }
  },
  async queue(batch, env, ctx): Promise<void> {
    try {
      await (queueRole(batch.queue) === "api-sweeps"
        ? handleSweepBatch(batch, env)
        : handleQueueBatch(batch, gatedEnv(env), ctx));
    } catch (error) {
      await reportUnhandledError(env, ctx, error);
      throw error;
    }
  },
  async scheduled(controller, env, ctx): Promise<void> {
    try {
      await (controller.cron === BACKEND_TICK
        ? runBackgroundCrons(env, controller.scheduledTime)
        : handleScheduled(controller, gatedEnv(env), ctx));
    } catch (error) {
      await reportUnhandledError(env, ctx, error);
      throw error;
    }
  },
  // Save by email (src/email). Attachments go to this Worker's own upload
  // route, so a PUT to its own origin runs the fetch handler in-process.
  async email(message, env, ctx): Promise<void> {
    const ownFetch: Deps["fetch"] = (input, init) =>
      env.FILES_BASE && new URL(input).origin === env.FILES_BASE
        ? handler.fetch(inProcessRequest(input, init), env, ctx)
        : fetch(input, init);
    try {
      await handleEmail(
        message,
        {
          INBOUND_EMAIL_DOMAIN: env.INBOUND_EMAIL_DOMAIN,
          MAX_BODY_BYTES: env.MAX_BODY_BYTES,
          BACKEND_INBOUND: backendInbound(env),
        },
        emailDeps(ownFetch)
      );
    } catch (error) {
      await reportUnhandledError(env, ctx, error);
      throw error;
    }
  },
} satisfies ExportedHandler<Env>;
