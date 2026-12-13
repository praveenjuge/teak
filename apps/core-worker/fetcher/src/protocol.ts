import { PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES } from "../../../../packages/shared/files/pageArchive";
import { FILES_UPLOAD_MAX_BYTES } from "../../../../packages/shared/files/storage";
import type { FilesRemoteAssetKind } from "../../src/protocol/remoteAsset";
import type { FilesScrapeResult } from "../../src/protocol/rendering";

export const FETCHER_PORT = 8080;
export const FETCHER_PROTOCOL = 4;
export const FETCHER_PATH = "/fetch";
export const FETCHER_PAGE_PATH = "/fetch-page";
export const FETCHER_HOP_PATH = "/hop";
/**
 * A hop like FETCHER_HOP_PATH whose body streams back as it arrives instead
 * of being held, for podcast episode audio.
 */
export const FETCHER_STREAM_PATH = "/hop-stream";

/**
 * A link's saved copy, built here so the Worker only moves bytes. The body is
 * the page, gzipped; the job (`FetcherArchiveJob`) is JSON in
 * FETCHER_JOB_HEADER. A 200 is the copy's HTML, its facts in
 * FETCHER_ARCHIVE_HEADERS; a page that can't be read is 422 `{error, reason}`.
 */
export const FETCHER_ARCHIVE_PATH = "/archive-page";
/**
 * The article in a saved copy. The body is the copy's HTML; the job
 * (`FetcherArticleJob`) is JSON in FETCHER_JOB_HEADER. A 200 is JSON, a
 * `ParsedArticle` (src/pageArchive/articleParse.ts).
 */
export const FETCHER_ARTICLE_PATH = "/extract-article";
export const FETCHER_JOB_HEADER = "x-teak-job";

/** Must equal CONTAINER_BUSY_STATUS in container/src/protocol.ts. */
export const FETCHER_BUSY_STATUS = 503;

export const FETCHER_MAX_IN_FLIGHT = 4;
export const FETCHER_MAX_STREAMS = 1;
export const FETCHER_MAX_JOBS = 2;
/** A job's body: a snapshot (20 MiB gzipped) or a saved copy. */
export const FETCHER_JOB_MAX_BYTES = PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES;
export const FETCHER_ARCHIVE_MAX_TIMEOUT_MS = 3 * 60 * 1000;

export interface FetcherArchiveJob {
  capturedAt: number;
  lean?: true;
  pageUrl: string;
  source: "extension" | "server";
  timeoutMs: number;
}

export const FETCHER_ARCHIVE_HEADERS = {
  baseUrl: "x-teak-archive-base-url",
  kind: "x-teak-archive-kind",
} as const;

export interface FetcherArticleJob {
  maxMarkdownChars?: number;
  pageUrl: string;
}

/** Why a job's body couldn't be read: not gzip, or past its size cap. */
export type FetcherJobFailureReason = "invalid_page" | "too_large";

export interface FetcherRequest {
  fallbackContentType?: string;
  kind: FilesRemoteAssetKind;
  pageUrl?: string;
  url: string;
}

export const FETCHER_HEADERS = {
  contentType: "x-teak-asset-content-type",
  height: "x-teak-asset-height",
  width: "x-teak-asset-width",
} as const;

export interface FetcherPageRequest {
  selectors: string[];
  url: string;
}

export interface FetcherPageResponse {
  /**
   * False when the page's Cache-Control says `no-store` or `private`, so the
   * Worker must not keep it for other requests.
   */
  cacheable: boolean;
  charset: string;
  html: string;
  pageUrl: string;
  selectors: FilesScrapeResult["selectors"];
}

export const FETCHER_HOP_REQUEST_HEADERS = ["accept", "user-agent"] as const;
export const FETCHER_HOP_MAX_BYTES = 4 * 1024 * 1024;
export const FETCHER_HOP_MAX_TIMEOUT_MS = 30_000;
export const FETCHER_STREAM_MAX_BYTES = FILES_UPLOAD_MAX_BYTES;
export const FETCHER_STREAM_MAX_TIMEOUT_MS = 5 * 60 * 1000;

export const FETCHER_HOP_METHODS = ["GET", "HEAD"] as const;

export interface FetcherHopRequest {
  addresses: string[];
  headers: Partial<
    Record<(typeof FETCHER_HOP_REQUEST_HEADERS)[number], string>
  >;
  maxBytes: number;
  method?: (typeof FETCHER_HOP_METHODS)[number];
  timeoutMs: number;
  url: string;
}

/**
 * A 200 from FETCHER_HOP_PATH or FETCHER_STREAM_PATH carries the upstream
 * body (at most `maxBytes + 1` bytes) with the upstream status and headers in these. A hop
 * the policy refuses, or that fails, is 422 `{error, reason}`.
 */
export const FETCHER_HOP_RESPONSE_HEADERS = {
  contentLength: "x-teak-hop-content-length",
  contentType: "x-teak-hop-content-type",
  location: "x-teak-hop-location",
  status: "x-teak-hop-status",
} as const;

export type FetcherHopFailureReason = "blocked_url" | "fetch_failed";
