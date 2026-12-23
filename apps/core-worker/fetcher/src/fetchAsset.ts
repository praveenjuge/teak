import { Clock, Effect, Result } from "effect";
import {
  type DnsResolver,
  type PinnedFetch,
  SsrfError,
} from "../../../../packages/shared/files/ssrf";
import {
  readBodyWithLimitEffect,
  safeFetchEffect,
} from "../../src/http/safeFetch";
import {
  FILES_REMOTE_ASSET_MAX_BYTES,
  FILES_REMOTE_ASSET_MAX_URL_LENGTH,
  type FilesRemoteAssetSkipReason,
  isRemoteAssetContentTypeAllowed,
  isRemoteAssetPageUrl,
  resolveRemoteAssetContentType,
} from "../../src/protocol/remoteAsset";
import type { FetcherRequest } from "./protocol";
import { readRemoteImageDimensions } from "./remoteImageDimensions";
import { browserUserAgent } from "./userAgent";

const MAX_CONTENT_TYPE_LENGTH = 255;

export const parseFetcherRequest = (value: unknown): FetcherRequest | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const { fallbackContentType, kind, pageUrl, url } = value as Record<
    string,
    unknown
  >;
  if (
    (kind !== "image" && kind !== "video") ||
    typeof url !== "string" ||
    !url ||
    url.length > FILES_REMOTE_ASSET_MAX_URL_LENGTH ||
    (fallbackContentType !== undefined &&
      (typeof fallbackContentType !== "string" ||
        fallbackContentType.length > MAX_CONTENT_TYPE_LENGTH)) ||
    !(pageUrl === undefined || isRemoteAssetPageUrl(pageUrl))
  ) {
    return null;
  }
  return {
    kind,
    url,
    ...(fallbackContentType ? { fallbackContentType } : {}),
    ...(pageUrl ? { pageUrl } : {}),
  };
};

// What a browser sends to another site by default
// (strict-origin-when-cross-origin): only the page's origin, so the asset host
// never learns which page, and nothing on a hop from an https page to http.
const refererFor = (
  pageUrl: string | undefined,
  targetUrl: string
): string | undefined => {
  if (!pageUrl) {
    return;
  }
  const page = new URL(pageUrl);
  return page.protocol === "https:" && new URL(targetUrl).protocol === "http:"
    ? undefined
    : `${page.origin}/`;
};

export type FetchAssetOutcome =
  | {
      bytes: Uint8Array;
      contentType: string;
      height?: number;
      ok: true;
      width?: number;
    }
  | { ok: false; reason: FilesRemoteAssetSkipReason; status?: number };

export interface FetchAssetDeps {
  pinnedFetch: PinnedFetch;
  resolveDns: DnsResolver;
}

const skip = (
  reason: FilesRemoteAssetSkipReason,
  status?: number
): FetchAssetOutcome => ({
  ok: false,
  reason,
  ...(status === undefined ? {} : { status }),
});

export const discardBody = (response: Response) => {
  const body = response.body;
  return body
    ? Effect.ignore(Effect.tryPromise(() => body.cancel()))
    : Effect.void;
};

export const fetchRemoteAsset = Effect.fn("fetchRemoteAsset")(function* (
  request: FetcherRequest,
  { pinnedFetch, resolveDns }: FetchAssetDeps,
  signal?: AbortSignal
): Effect.fn.Return<FetchAssetOutcome> {
  const maxBytes = FILES_REMOTE_ASSET_MAX_BYTES[request.kind];
  const fetchHop: PinnedFetch = (url, addresses, init) => {
    const referer = refererFor(request.pageUrl, url);
    const headers = new Headers(init.headers);
    if (referer) {
      headers.set("referer", referer);
    }
    return pinnedFetch(url, addresses, { ...init, headers });
  };
  const fetched = yield* Effect.result(
    safeFetchEffect(
      request.url,
      resolveDns,
      // The browser the page scrape presents as. Some image CDNs block other
      // clients outright: Figma's s3-alpha.figma.com sits behind AWS WAF bot
      // control, which answers 403 to undici's default `node` agent.
      {
        headers: {
          "user-agent": browserUserAgent(yield* Clock.currentTimeMillis),
        },
        ...(signal ? { signal } : {}),
      },
      fetchHop
    )
  );
  if (Result.isFailure(fetched)) {
    const error = fetched.failure;
    if (error instanceof SsrfError) {
      return skip("blocked_url");
    }
    return skip("fetch_failed");
  }

  const { response } = fetched.success;
  if (!response.ok) {
    yield* discardBody(response);
    return skip("http_error", response.status);
  }

  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    yield* discardBody(response);
    return skip("too_large");
  }

  const contentType = resolveRemoteAssetContentType(
    response.headers.get("content-type"),
    request.url,
    request.fallbackContentType
  );
  if (
    !(contentType && isRemoteAssetContentTypeAllowed(request.kind, contentType))
  ) {
    yield* discardBody(response);
    return skip("unsupported_type");
  }

  const read = yield* Effect.result(
    readBodyWithLimitEffect(response, maxBytes)
  );
  if (Result.isFailure(read)) {
    const error = read.failure;
    return error instanceof Error && error.message.startsWith("body_too_large")
      ? skip("too_large")
      : skip("fetch_failed");
  }
  const bytes = read.success;
  if (!bytes.byteLength) {
    return skip("empty");
  }

  if (request.kind === "video") {
    return { bytes, contentType, ok: true };
  }
  const dimensions = readRemoteImageDimensions(bytes);
  return dimensions
    ? { bytes, contentType, ok: true, ...dimensions }
    : skip("invalid_image");
});
