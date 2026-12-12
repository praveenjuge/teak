import { Effect, Result } from "effect";

import {
  RedirectError,
  SsrfError,
} from "../../../../packages/shared/files/ssrf";
import {
  readBodyWithLimitEffect,
  safeFetchEffect,
} from "../../src/http/safeFetch";
import {
  FILES_LINK_PAGE_MAX_URL_LENGTH,
  type FilesLinkPageFailureReason,
} from "../../src/protocol/linkPage";
import { FILES_SCRAPE_LIMITS } from "../../src/protocol/rendering";
import { buildSelectorResultsFromHtml } from "../../src/protocol/staticHtml";
import { discardBody, type FetchAssetDeps } from "./fetchAsset";
import type { FetcherPageRequest, FetcherPageResponse } from "./protocol";
import { browserUserAgent } from "./userAgent";

export const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_CONTENT_TYPE_LENGTH = 255;

const UNCACHEABLE = /(?:^|[\s,])(?:no-store|private)(?:$|[\s,=])/i;

/** What Chrome sends when someone opens a link in a new tab. */
const navigationHeaders = () => ({
  accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "sec-fetch-user": "?1",
  "upgrade-insecure-requests": "1",
  "user-agent": browserUserAgent(),
});

/**
 * A bot filter's challenge page, which only a browser running its script
 * gets past. AWS WAF serves it as a 202 and Cloudflare as a 403, both with a
 * small HTML page that is no copy of the page asked for.
 */
const isBotChallenge = (headers: Headers): boolean =>
  headers.get("x-amzn-waf-action")?.toLowerCase() === "challenge" ||
  headers.get("cf-mitigated")?.toLowerCase() === "challenge";

export const parseFetcherPageRequest = (
  value: unknown
): FetcherPageRequest | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const { selectors, url } = value as Record<string, unknown>;
  if (
    typeof url !== "string" ||
    !url ||
    url.length > FILES_LINK_PAGE_MAX_URL_LENGTH ||
    !Array.isArray(selectors) ||
    selectors.length === 0 ||
    selectors.length > FILES_SCRAPE_LIMITS.selectors ||
    selectors.some(
      (selector) =>
        typeof selector !== "string" ||
        !selector ||
        selector.length > FILES_SCRAPE_LIMITS.selectorChars
    )
  ) {
    return null;
  }
  return { selectors: selectors as string[], url };
};

const CHARSET_IN_CONTENT_TYPE = /charset\s*=\s*["']?([^\s"';]+)/i;
const CHARSET_IN_META = /<meta\b[^>]*?charset\s*=\s*["']?\s*([\w.:-]+)/i;
const ENCODING_IN_XML_DECLARATION =
  /^<\?xml\b[^>]*?\bencoding\s*=\s*["']([\w.:-]+)["']/;
// Browsers look for a <meta> charset in the first 1024 bytes only.
const META_PRESCAN_BYTES = 1024;

const decoderFor = (label: string | undefined): TextDecoder | null => {
  if (!label) {
    return null;
  }
  return Result.try(() => {
    const decoder = new TextDecoder(label.trim());
    // A page cannot declare UTF-16 in its own ASCII-compatible bytes; HTML
    // treats such a <meta> as UTF-8.
    return decoder.encoding.startsWith("utf-16")
      ? new TextDecoder("utf-8")
      : decoder;
  }).pipe(Result.getOrElse(() => null));
};

export const decodeHtml = (
  bytes: Uint8Array,
  contentType: string | null
): { charset: string; html: string } => {
  let decoder: TextDecoder | null = null;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    decoder = new TextDecoder("utf-8");
  } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    decoder = new TextDecoder("utf-16be");
  } else if (bytes[0] === 0xff && bytes[1] === 0xfe) {
    decoder = new TextDecoder("utf-16le");
  }
  decoder ??= decoderFor(contentType?.match(CHARSET_IN_CONTENT_TYPE)?.[1]);
  const prescan = new TextDecoder("latin1").decode(
    bytes.subarray(0, META_PRESCAN_BYTES)
  );
  // An XHTML page may name its encoding in its XML declaration instead.
  decoder ??= decoderFor(prescan.match(ENCODING_IN_XML_DECLARATION)?.[1]);
  decoder ??= decoderFor(prescan.match(CHARSET_IN_META)?.[1]);
  decoder ??= new TextDecoder("utf-8");
  return { charset: decoder.encoding, html: decoder.decode(bytes) };
};

export type FetchPageOutcome =
  | ({ ok: true } & FetcherPageResponse)
  | {
      contentType?: string;
      ok: false;
      reason: FilesLinkPageFailureReason;
      status?: number;
    };

const HTML_TYPE_REGEX = /text\/html|application\/xhtml\+xml/i;

const fail = (
  reason: FilesLinkPageFailureReason,
  extra: { contentType?: string; status?: number } = {}
): FetchPageOutcome => ({ ok: false, reason, ...extra });

export const fetchLinkPage = Effect.fn("fetchLinkPage")(function* (
  request: FetcherPageRequest,
  { pinnedFetch, resolveDns }: FetchAssetDeps,
  signal: AbortSignal
): Effect.fn.Return<FetchPageOutcome> {
  const fetched = yield* Effect.result(
    safeFetchEffect(
      request.url,
      resolveDns,
      { headers: navigationHeaders(), signal },
      pinnedFetch
    )
  );
  if (Result.isFailure(fetched)) {
    const error = fetched.failure;
    return fail(
      error instanceof SsrfError &&
        !(error instanceof RedirectError) &&
        error.reason !== "dns_resolution_failed"
        ? "blocked_url"
        : "fetch_failed"
    );
  }

  const { finalUrl, response } = fetched.success;
  if (isBotChallenge(response.headers)) {
    yield* discardBody(response);
    // The site refused the fetcher, whatever status the challenge came with.
    return fail("http_error", { status: 403 });
  }
  if (!response.ok) {
    yield* discardBody(response);
    return fail("http_error", { status: response.status });
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!HTML_TYPE_REGEX.test(contentType)) {
    yield* discardBody(response);
    return fail("unsupported_type", {
      contentType: contentType.slice(0, MAX_CONTENT_TYPE_LENGTH),
    });
  }

  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_PAGE_BYTES) {
    yield* discardBody(response);
    return fail("too_large");
  }

  const read = yield* Effect.result(
    readBodyWithLimitEffect(response, MAX_PAGE_BYTES)
  );
  if (Result.isFailure(read)) {
    const error = read.failure;
    return error instanceof Error && error.message.startsWith("body_too_large")
      ? fail("too_large")
      : fail("fetch_failed");
  }

  const { charset, html } = decodeHtml(read.success, contentType);
  return {
    cacheable: !UNCACHEABLE.test(response.headers.get("cache-control") ?? ""),
    charset,
    html,
    ok: true,
    pageUrl: finalUrl,
    selectors: buildSelectorResultsFromHtml(
      html,
      request.selectors.map((selector) => ({ selector }))
    ),
  };
});
