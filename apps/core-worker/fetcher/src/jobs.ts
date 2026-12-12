import { type Cause, Effect } from "effect";
import {
  PAGE_SNAPSHOT_MAX_BYTES,
  PAGE_SNAPSHOT_MAX_RAW_BYTES,
} from "../../../../packages/shared/files/pageArchive";
import {
  readBodyWithLimitEffect,
  safeFetchEffect,
} from "../../src/http/safeFetch";
import { parseArticleEffect } from "../../src/pageArchive/articleParse";
import {
  PAGE_ARCHIVE_LEAN_MAX_INPUT_BYTES,
  PAGE_ARCHIVE_LEAN_MAX_REQUESTS,
  PAGE_ARCHIVE_MAX_TEXT_BYTES,
  type PageArchive,
  type PageArchiveDeps,
  pageArchive,
} from "../../src/pageArchive/inline";
import { isRemoteAssetPageUrl } from "../../src/protocol/remoteAsset";
import { TEAKBOT_USER_AGENT } from "../../src/userAgent";
import {
  discardBody,
  type FetchAssetDeps,
  fetchRemoteAsset,
} from "./fetchAsset";
import {
  FETCHER_ARCHIVE_MAX_TIMEOUT_MS,
  type FetcherArchiveJob,
  type FetcherArticleJob,
  type FetcherJobFailureReason,
} from "./protocol";

const MAX_URL_LENGTH = 4096;
const MAX_MARKDOWN_CHARS = 1_000_000;
const SUBRESOURCE_TIMEOUT_MS = 15_000;

export type ResizeImage = NonNullable<PageArchiveDeps["images"]>["resize"];

export interface JobDeps extends FetchAssetDeps {
  /** Scales a wide image down; without it, images keep their size. */
  resizeImage?: ResizeImage;
}

export type JobOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; reason: FetcherJobFailureReason };

const isPageUrl = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= MAX_URL_LENGTH &&
  isRemoteAssetPageUrl(value);

const isPositiveInteger = (value: unknown, max: number): value is number =>
  typeof value === "number" &&
  Number.isSafeInteger(value) &&
  value > 0 &&
  value <= max;

export const parseArchiveJob = (value: unknown): FetcherArchiveJob | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const { capturedAt, lean, pageUrl, source, timeoutMs } = value as Record<
    string,
    unknown
  >;
  if (
    typeof capturedAt !== "number" ||
    !Number.isFinite(capturedAt) ||
    !(lean === undefined || lean === true) ||
    !isPageUrl(pageUrl) ||
    (source !== "extension" && source !== "server") ||
    !isPositiveInteger(timeoutMs, FETCHER_ARCHIVE_MAX_TIMEOUT_MS)
  ) {
    return null;
  }
  return {
    capturedAt,
    pageUrl,
    source,
    timeoutMs,
    ...(lean ? { lean } : {}),
  };
};

export const parseArticleJob = (value: unknown): FetcherArticleJob | null => {
  if (!value || typeof value !== "object") {
    return null;
  }
  const { maxMarkdownChars, pageUrl } = value as Record<string, unknown>;
  if (
    !(
      isPageUrl(pageUrl) &&
      (maxMarkdownChars === undefined ||
        isPositiveInteger(maxMarkdownChars, MAX_MARKDOWN_CHARS))
    )
  ) {
    return null;
  }
  return {
    pageUrl,
    ...(maxMarkdownChars === undefined ? {} : { maxMarkdownChars }),
  };
};

/** The page the extension sent or the Worker fetched, gunzipped. */
const gunzipPage = Effect.fn("gunzipPage")(function* (
  gzipped: Uint8Array<ArrayBuffer>
): Effect.fn.Return<JobOutcome<string>> {
  if (gzipped.byteLength > PAGE_SNAPSHOT_MAX_BYTES) {
    return { ok: false, reason: "too_large" };
  }
  const unzipped = yield* readBodyWithLimitEffect(
    new Response(
      new Blob([gzipped]).stream().pipeThrough(new DecompressionStream("gzip"))
    ),
    PAGE_SNAPSHOT_MAX_RAW_BYTES
  ).pipe(
    Effect.orElseSucceed((error) =>
      error instanceof Error && error.message.startsWith("body_too_large")
        ? ("too_large" as const)
        : ("invalid_page" as const)
    )
  );
  return typeof unzipped === "string"
    ? { ok: false, reason: unzipped }
    : { ok: true, value: new TextDecoder("utf-8").decode(unzipped) };
});

/**
 * The archive's fetches, all under the same checks as every other fetch
 * here: stylesheets and fonts as TeakBot, images as the asset fetch does
 * them (a browser's agent, the page's origin as Referer).
 */
export const createJobFetchers = (
  deps: JobDeps,
  pageUrl: string
): PageArchiveDeps => {
  const subresourceSignal = (signal?: AbortSignal) => {
    const timeout = AbortSignal.timeout(SUBRESOURCE_TIMEOUT_MS);
    return signal ? AbortSignal.any([signal, timeout]) : timeout;
  };
  const fetchTextOrThrow = Effect.fn("fetchText")(function* (
    url: string,
    accept: string,
    signal?: AbortSignal
  ) {
    const { finalUrl, response } = yield* safeFetchEffect(
      url,
      deps.resolveDns,
      {
        headers: { accept, "user-agent": TEAKBOT_USER_AGENT },
        signal: subresourceSignal(signal),
      },
      deps.pinnedFetch
    );
    if (!response.ok) {
      yield* discardBody(response);
      return null;
    }
    return {
      body: yield* readBodyWithLimitEffect(
        response,
        PAGE_ARCHIVE_MAX_TEXT_BYTES
      ),
      contentType: response.headers.get("content-type") ?? "",
      finalUrl,
    };
  });
  // PageArchiveDeps accepts Promise callbacks for each subresource.
  const fetchText = (url: string, accept: string, signal?: AbortSignal) =>
    Effect.runPromise(
      fetchTextOrThrow(url, accept, signal).pipe(
        Effect.orElseSucceed(() => null)
      ),
      { signal }
    );
  const fetchImage = Effect.fn("fetchImage")(function* (
    url: string,
    signal?: AbortSignal
  ) {
    const outcome = yield* fetchRemoteAsset(
      { kind: "image", pageUrl, url },
      deps,
      subresourceSignal(signal)
    );
    return outcome.ok
      ? {
          body: outcome.bytes,
          contentType: outcome.contentType,
          ...(outcome.width ? { width: outcome.width } : {}),
          ...(outcome.height ? { height: outcome.height } : {}),
        }
      : null;
  });
  const { resizeImage } = deps;
  return {
    fetchAsset: (url, kind, signal) =>
      kind === "image"
        ? Effect.runPromise(fetchImage(url, signal), { signal })
        : fetchText(url, "font/woff2, font/woff, */*;q=0.1", signal),
    fetchText: (url, signal) => fetchText(url, "text/css, */*;q=0.1", signal),
    ...(resizeImage ? { images: { resize: resizeImage } } : {}),
  };
};

/** `/archive-page`: the saved copy of the gzipped page in `body`. */
export const runArchiveJob = Effect.fn("runArchiveJob")(function* (
  job: FetcherArchiveJob,
  body: Uint8Array<ArrayBuffer>,
  deps: JobDeps,
  signal?: AbortSignal
): Effect.fn.Return<JobOutcome<PageArchive>, Cause.UnknownError> {
  const deadline = Date.now() + job.timeoutMs;
  const page = yield* gunzipPage(body);
  if (!page.ok) {
    return page;
  }
  const archive = yield* pageArchive({
    ...createJobFetchers(deps, job.pageUrl),
    signal,
    capturedAt: job.capturedAt,
    deadline,
    html: page.value,
    pageUrl: job.pageUrl,
    source: job.source,
    ...(job.lean
      ? {
          maxInputBytes: PAGE_ARCHIVE_LEAN_MAX_INPUT_BYTES,
          maxRequests: PAGE_ARCHIVE_LEAN_MAX_REQUESTS,
        }
      : {}),
  });
  return { ok: true, value: archive };
});

/** `/extract-article`: the article in the saved copy in `body`. */
export const runArticleJob = (job: FetcherArticleJob, body: Uint8Array) =>
  parseArticleEffect(
    new TextDecoder("utf-8").decode(body),
    job.pageUrl,
    job.maxMarkdownChars
  );
