import { PAGE_ARCHIVE_ROLE } from "@teak/shared/files/pageArchive";
import {
  FILES_PRIVATE_CACHE_CONTROL,
  parseCardObjectKey,
} from "@teak/shared/files/storage";
import { Effect, Result } from "effect";
import { fromPromise } from "../boundary/entry";
import { objectIsFrozen } from "../deletionGate/deletionGate";
import type { CoreEnv } from "../index";
import { signedFileCheck } from "./signedLinks";
import { PAGE_ARCHIVE_CONTENT_SECURITY_POLICY } from "../pageArchive/inline";
import { type PreparedTextRead, readPreparedText } from "../preparedText/read";
import {
  type FilesErrorCode,
  filesErrorEnvelope,
  SIGNED_REQUEST_HEADERS,
} from "../protocol";
import { readSecret, settings } from "../services/config";
import { uuidUnsafe } from "../services/crypto";

// What the files origin's answers share: the signature check, the headers a
// stored file is served with, and the refusals.

export const decodeObjectKey = (pathname: string): string =>
  Result.try(() => decodeURIComponent(pathname.replace(/^\/+/, ""))).pipe(
    Result.getOrElse(() => "")
  );

export const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });

export const requestIdOf = (request: Request): string =>
  request.headers.get(SIGNED_REQUEST_HEADERS.requestId) ?? uuidUnsafe();

export const signedUrlError = (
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

export const methodNotAllowed = (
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

export const allowAnyOriginForSignedUrl = (headers: Headers): void => {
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

export const corsPreflight = (): Response => {
  const headers = new Headers();
  allowAnyOriginForSignedUrl(headers);
  return new Response(null, { status: 204, headers });
};

export const noStore = (code: number): Response =>
  new Response(null, {
    status: code,
    headers: { "Cache-Control": "no-store" },
  });

/** The Cache API's largest object; export archives reach 5 GB. */
export const EDGE_CACHE_MAX_BYTES = 512 * 1024 * 1024;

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
export const sandboxActiveContent = (headers: Headers): void => {
  if (
    !headers.has("Content-Security-Policy") &&
    isScriptableContentType(headers.get("Content-Type") ?? "")
  ) {
    headers.set("Content-Security-Policy", ACTIVE_CONTENT_SECURITY_POLICY);
  }
};

export const applyObjectHeaders = (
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

/** The refusal for a file URL whose signature doesn't hold, or null. */
export const signedObjectRefusal = Effect.fnUntraced(function* (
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

/** Headers that make a GET partial or conditional. */
export const PARTIAL_OR_CONDITIONAL = [
  "range",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "if-unmodified-since",
];

/**
 * Whether the object is frozen for deletion, and R2's answer, asked at the
 * same time: a frozen object's read is thrown away unread.
 */
export const frozenAnd = <A>(
  env: CoreEnv,
  key: string,
  read: Effect.Effect<A>
): Effect.Effect<readonly [boolean, A]> =>
  Effect.all([fromPromise(() => objectIsFrozen(env, key)), read], {
    concurrency: 2,
  });

export const cancelBody = (object: R2Object | R2ObjectBody | null) =>
  object && "body" in object
    ? fromPromise(() => object.body.cancel())
    : Effect.void;

export const preparedTextResponse = Effect.fnUntraced(function* (
  env: CoreEnv,
  wanted: PreparedTextRead
) {
  const response = yield* readPreparedText(env, wanted);
  if (response.ok) {
    allowAnyOriginForSignedUrl(response.headers);
  }
  return response;
});
