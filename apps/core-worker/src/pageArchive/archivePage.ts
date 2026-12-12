import {
  type FilesArchivePageParams,
  type FilesArchivePageResult,
  PAGE_ARCHIVE_ROLE,
  PAGE_SNAPSHOT_MAX_BYTES,
  PAGE_SNAPSHOT_ROLE,
} from "@teak/shared/files/pageArchive";
import {
  isValidObjectKey,
  parseCardObjectKey,
} from "@teak/shared/files/storage";
import { Effect } from "effect";
import {
  FETCHER_ARCHIVE_HEADERS,
  FETCHER_ARCHIVE_PATH,
  type FetcherArchiveJob,
} from "../../fetcher/src/protocol";
import { SCRAPE_ELEMENTS } from "../linkPreview/selectors";
import {
  CONTAINER_START_ALLOWANCE_MS,
  type ContainerError,
  containerStep,
  RendererUnavailable,
} from "../media/containerPool";
import { fetcherJob } from "../media/linkFetcher";
import { type LinkPageEnv, linkPage } from "../media/linkPage";
import { InvalidOpInput, runOpEffect } from "../opFailure";
import {
  FILES_LINK_PAGE_MAX_URL_LENGTH,
  isRemoteAssetPageUrl,
} from "../protocol";
import { FilesBucket, R2ReadFailed } from "../services/filesBucket";

export type ArchivePageEnv = LinkPageEnv & { BUCKET: R2Bucket };

/** Leaves the step's 5 minutes room to write and record the copy. */
const ARCHIVE_DEADLINE_MS = 3 * 60 * 1000;
/** The least time the fetcher gets, however long the page took to read. */
const ARCHIVE_MIN_TIMEOUT_MS = 30_000;
/** Past the fetcher's own deadline: the fetches it started, and the render. */
const ARCHIVE_RENDER_ALLOWANCE_MS = 45_000;

const cardsRoot = (key: string): string | null => {
  const index = key.indexOf("/cards/");
  return index > 0 ? key.slice(0, index + "/cards/".length) : null;
};

export const parseArchivePageParams = (
  params: Record<string, unknown>
): FilesArchivePageParams => {
  const { capturedAt, destinationKey, fresh, lean, snapshotKey, url } = params;
  if (
    typeof url !== "string" ||
    !isRemoteAssetPageUrl(url) ||
    url.length > FILES_LINK_PAGE_MAX_URL_LENGTH ||
    typeof capturedAt !== "number" ||
    !Number.isFinite(capturedAt)
  ) {
    throw new InvalidOpInput("invalid_archive_page_params");
  }
  if (
    typeof destinationKey !== "string" ||
    !isValidObjectKey(destinationKey) ||
    parseCardObjectKey(destinationKey).role !== PAGE_ARCHIVE_ROLE
  ) {
    throw new InvalidOpInput("invalid_storage_key");
  }
  if (snapshotKey !== undefined) {
    const root = cardsRoot(destinationKey);
    const parsed =
      typeof snapshotKey === "string" ? parseCardObjectKey(snapshotKey) : {};
    // Only the same account's pending snapshot uploads may be read.
    if (
      typeof snapshotKey !== "string" ||
      !isValidObjectKey(snapshotKey) ||
      !root ||
      cardsRoot(snapshotKey) !== root ||
      parsed.role !== PAGE_SNAPSHOT_ROLE
    ) {
      throw new InvalidOpInput("invalid_storage_key");
    }
  }
  return {
    capturedAt,
    destinationKey,
    url,
    ...(fresh === true ? { fresh: true } : {}),
    ...(lean === true ? { lean: true } : {}),
    ...(typeof snapshotKey === "string" ? { snapshotKey } : {}),
  };
};

const failureFromPage = (
  reason: string,
  status?: number
): Extract<FilesArchivePageResult, { stored: false }> => {
  switch (reason) {
    case "blocked_url":
      return { reason: "blocked_url", stored: false };
    case "too_large":
      return { reason: "too_large", stored: false };
    case "unsupported_type":
      return { reason: "not_html", stored: false };
    case "http_error":
      return {
        reason: "http_error",
        stored: false,
        ...(status ? { status } : {}),
      };
    default:
      return { reason: "unreachable", stored: false };
  }
};

/** The extension's gzipped page, or null when it's gone or too big. */
const readSnapshot = (
  bucket: R2Bucket,
  key: string
): Effect.Effect<Uint8Array<ArrayBuffer> | null, R2ReadFailed> =>
  Effect.gen(function* () {
    const object = yield* FilesBucket.use((files) => files.get(key));
    if (!object) {
      return null;
    }
    if (object.size > PAGE_SNAPSHOT_MAX_BYTES) {
      yield* Effect.promise(() => object.body.cancel().catch(() => undefined));
      return null;
    }
    return new Uint8Array(
      yield* Effect.tryPromise({
        catch: (cause) => new R2ReadFailed({ cause, key }),
        try: () => object.arrayBuffer(),
      })
    );
  }).pipe(Effect.provide(FilesBucket.layer(bucket)));

type FetcherArchive =
  | {
      bytes: Uint8Array<ArrayBuffer>;
      kind: "full" | "text_only";
      pageUrl: string;
    }
  | { reason: string; skipped: true };

/** The copy the link fetcher builds from `gzipped`, or why it read nothing. */
const buildInFetcher = (
  env: ArchivePageEnv,
  job: FetcherArchiveJob,
  gzipped: Uint8Array<ArrayBuffer>
): Effect.Effect<FetcherArchive, ContainerError> =>
  Effect.gen(function* () {
    const response = yield* fetcherJob(
      env,
      FETCHER_ARCHIVE_PATH,
      job,
      gzipped,
      job.timeoutMs + ARCHIVE_RENDER_ALLOWANCE_MS + CONTAINER_START_ALLOWANCE_MS
    );
    if (response.status === 422) {
      const body = (yield* Effect.promise(() =>
        response.json().catch(() => null)
      )) as { reason?: unknown } | null;
      return {
        reason: typeof body?.reason === "string" ? body.reason : "invalid_page",
        skipped: true,
      } as const;
    }
    if (!response.ok) {
      yield* Effect.promise(
        async () => await response.body?.cancel().catch(() => undefined)
      );
      return yield* new RendererUnavailable(
        `fetcher_status_${response.status}`
      );
    }
    const kind = response.headers.get(FETCHER_ARCHIVE_HEADERS.kind);
    const pageUrl = response.headers.get(FETCHER_ARCHIVE_HEADERS.baseUrl);
    if (
      !((kind === "full" || kind === "text_only") && pageUrl) ||
      pageUrl.length > FILES_LINK_PAGE_MAX_URL_LENGTH ||
      !isRemoteAssetPageUrl(pageUrl)
    ) {
      yield* Effect.promise(
        async () => await response.body?.cancel().catch(() => undefined)
      );
      return yield* new RendererUnavailable("fetcher_bad_response");
    }
    const bytes = new Uint8Array(
      yield* containerStep(() => response.arrayBuffer())
    );
    return { bytes, kind, pageUrl } as const;
  });

/**
 * `archive-page`: a link's saved copy, built by the link fetcher from the
 * extension's snapshot or from the page Teak fetches (the 24-hour copy
 * unless `fresh`), and written to `destinationKey`. The Worker only moves
 * bytes. A page that can't be had answers `stored: false`; a busy fetcher
 * fails with RENDERER_UNAVAILABLE, so the step retries.
 */
export const archivePage = (
  env: ArchivePageEnv,
  params: FilesArchivePageParams
): Effect.Effect<FilesArchivePageResult, ContainerError | R2ReadFailed> =>
  Effect.gen(function* () {
    const deadline = Date.now() + ARCHIVE_DEADLINE_MS;
    const jobFor = (
      pageUrl: string,
      source: FetcherArchiveJob["source"]
    ): FetcherArchiveJob => ({
      capturedAt: params.capturedAt,
      pageUrl,
      source,
      timeoutMs: Math.max(ARCHIVE_MIN_TIMEOUT_MS, deadline - Date.now()),
      ...(params.lean ? { lean: true } : {}),
    });
    let archive: FetcherArchive | null = null;
    let source: FetcherArchiveJob["source"] = "extension";
    const snapshot = params.snapshotKey
      ? yield* readSnapshot(env.BUCKET, params.snapshotKey)
      : null;
    if (snapshot) {
      archive = yield* buildInFetcher(
        env,
        jobFor(params.url, "extension"),
        snapshot
      );
    }
    // A snapshot that was swept, is too big, or isn't gzip: the page itself.
    if (!archive || "skipped" in archive) {
      source = "server";
      const page = yield* linkPage(env, {
        ...(params.fresh ? { fresh: true } : {}),
        selectors: SCRAPE_ELEMENTS.map(({ selector }) => selector),
        url: params.url,
      });
      if (!page.fetched) {
        if (page.reason === "fetch_failed") {
          return yield* new RendererUnavailable("archive_page_fetch_failed");
        }
        return failureFromPage(page.reason, page.status);
      }
      archive = yield* buildInFetcher(
        env,
        jobFor(page.pageUrl, "server"),
        Uint8Array.fromBase64(page.htmlGzipBase64)
      );
    }
    if ("skipped" in archive) {
      return failureFromPage(
        archive.reason === "too_large" ? "too_large" : "unreachable"
      );
    }
    const { bytes, kind, pageUrl } = archive;
    yield* containerStep(() =>
      env.BUCKET.put(params.destinationKey, bytes, {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
      })
    );
    return {
      bytes: bytes.byteLength,
      kind,
      pageUrl,
      source,
      storageKey: params.destinationKey,
      stored: true,
    };
  });

/** `archivePage` for async code, throwing what it threw before. */
export const runArchivePage = (
  env: ArchivePageEnv,
  params: FilesArchivePageParams
): Promise<FilesArchivePageResult> => runOpEffect(archivePage(env, params));
