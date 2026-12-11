import { Effect } from "effect";
import {
  FETCHER_PAGE_PATH,
  type FetcherPageRequest,
  type FetcherPageResponse,
} from "../../fetcher/src/protocol";
import { errorMessage } from "../errors";
import { InvalidOpInput, runOpEffect } from "../opFailure";
import {
  FILES_LINK_PAGE_MAX_URL_LENGTH,
  type FilesLinkPageParams,
  type FilesLinkPageResult,
  type FilesScrapeResult,
  isLinkPageFailureReason,
} from "../protocol";
import { runCrypto, sha256Hex } from "../services/crypto";
import { log } from "../services/logging";
import { validScrapeSelectors } from "./browserRender";
import {
  type ContainerError,
  containerStep,
  RendererUnavailable,
} from "./containerPool";
import { fetcherPost, type LinkFetcherEnv } from "./linkFetcher";

export type LinkPageEnv = LinkFetcherEnv & {
  LINK_PAGE_CACHE?: KVNamespace;
};

export const LINK_PAGE_CACHE_TTL_SECONDS = 24 * 60 * 60;

export interface LinkPageDeps {
  random?: () => number;
  scrape?: (html: string, selectors: string[]) => Promise<FilesScrapeResult>;
}

export const parseLinkPageParams = (
  params: Record<string, unknown>
): FilesLinkPageParams => {
  const { url } = params;
  if (
    typeof url !== "string" ||
    !url ||
    url.length > FILES_LINK_PAGE_MAX_URL_LENGTH
  ) {
    throw new InvalidOpInput("invalid_link_page_params");
  }
  return {
    ...(params.fresh === true ? { fresh: true } : {}),
    selectors: validScrapeSelectors(params.selectors),
    url,
  };
};

const isPageResponse = (value: unknown): value is FetcherPageResponse => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const { cacheable, charset, html, pageUrl, selectors } = value as Record<
    string,
    unknown
  >;
  return (
    typeof charset === "string" &&
    typeof html === "string" &&
    typeof cacheable === "boolean" &&
    typeof pageUrl === "string" &&
    /^https?:\/\//i.test(pageUrl) &&
    Array.isArray(selectors) &&
    selectors.every(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        typeof (entry as { selector?: unknown }).selector === "string" &&
        Array.isArray((entry as { results?: unknown }).results)
    )
  );
};

const hasResults = (selectors: FilesScrapeResult["selectors"]) =>
  selectors.some((entry) => entry.results.length > 0);

const gzipBase64 = async (text: string): Promise<string> => {
  const compressed = new Uint8Array(
    await new Response(
      new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))
    ).arrayBuffer()
  );
  let binary = "";
  const CHUNK = 0x80_00;
  for (let offset = 0; offset < compressed.length; offset += CHUNK) {
    binary += String.fromCharCode(
      ...compressed.subarray(offset, offset + CHUNK)
    );
  }
  return btoa(binary);
};

const readFailure = async (
  response: Response
): Promise<FilesLinkPageResult> => {
  const body = (await response.json().catch(() => null)) as {
    contentType?: unknown;
    reason?: unknown;
    status?: unknown;
  } | null;
  const reason = isLinkPageFailureReason(body?.reason)
    ? body?.reason
    : "fetch_failed";
  return {
    fetched: false,
    reason,
    ...(typeof body?.status === "number" ? { status: body.status } : {}),
    ...(typeof body?.contentType === "string"
      ? { contentType: body.contentType }
      : {}),
  };
};

const LINK_PAGE_CACHE_VERSION = 1;

const cacheKey = async ({ selectors, url }: FilesLinkPageParams) =>
  `link-page:v${LINK_PAGE_CACHE_VERSION}:${await runCrypto(sha256Hex(JSON.stringify([url, selectors])))}`;

const readCached = async (
  cache: KVNamespace,
  key: string
): Promise<Extract<FilesLinkPageResult, { fetched: true }> | null> => {
  try {
    const value = await cache.get<FilesLinkPageResult>(key, "json");
    return value?.fetched === true ? value : null;
  } catch (error) {
    log.warn("fetch-link-page: cache read failed", {
      message: errorMessage(error),
    });
    return null;
  }
};

const writeCached = async (
  cache: KVNamespace,
  key: string,
  result: FilesLinkPageResult
) => {
  try {
    await cache.put(key, JSON.stringify(result), {
      expirationTtl: LINK_PAGE_CACHE_TTL_SECONDS,
    });
  } catch (error) {
    log.warn("fetch-link-page: cache write failed", {
      message: errorMessage(error),
    });
  }
};

/** Cancels a response body that won't be read, ignoring its errors. */
const discard = (response: Response): Effect.Effect<void> =>
  Effect.promise(
    async () => await response.body?.cancel().catch(() => undefined)
  );

/**
 * Selectors scraped in the browser when the static page found none. A
 * failed scrape keeps the static ones (and isn't cached) rather than failing.
 */
const scrapedInBrowser = async (
  page: FetcherPageResponse,
  params: FilesLinkPageParams,
  scrape: NonNullable<LinkPageDeps["scrape"]> | undefined
): Promise<{
  renderFailed: boolean;
  selectors: FilesScrapeResult["selectors"];
  source: "browser" | "static";
}> => {
  if (!(page.html && !hasResults(page.selectors) && scrape)) {
    return { renderFailed: false, selectors: page.selectors, source: "static" };
  }
  try {
    const { selectors } = await scrape(page.html, params.selectors);
    return { renderFailed: false, selectors, source: "browser" };
  } catch (error) {
    log.warn("fetch-link-page: browser scrape failed; keeping static", {
      message: errorMessage(error),
    });
    return { renderFailed: true, selectors: page.selectors, source: "static" };
  }
};

/**
 * A page through the link fetcher, or from the cache. A page the fetcher
 * couldn't read answers `fetched: false`; a fetcher that didn't answer, or
 * answered nonsense, fails with RENDERER_UNAVAILABLE.
 */
export const linkPage = (
  env: LinkPageEnv,
  params: FilesLinkPageParams,
  deps: LinkPageDeps = {}
): Effect.Effect<FilesLinkPageResult, ContainerError> =>
  Effect.gen(function* () {
    const cache = env.LINK_PAGE_CACHE;
    const key = cache ? yield* containerStep(() => cacheKey(params)) : "";
    const cached =
      cache && !params.fresh
        ? yield* Effect.promise(() => readCached(cache, key))
        : null;
    if (cached) {
      return cached;
    }

    const request: FetcherPageRequest = {
      selectors: params.selectors,
      url: params.url,
    };
    const response = yield* fetcherPost(
      env,
      FETCHER_PAGE_PATH,
      request,
      deps.random
    );
    if (response.status === 422) {
      return yield* containerStep(() => readFailure(response));
    }
    if (!response.ok) {
      yield* discard(response);
      return yield* new RendererUnavailable(
        `fetcher_status_${response.status}`
      );
    }
    const page: unknown = yield* Effect.promise(() =>
      response.json().catch(() => null)
    );
    if (!isPageResponse(page)) {
      return yield* new RendererUnavailable("fetcher_bad_response");
    }

    const { renderFailed, selectors, source } = yield* Effect.promise(() =>
      scrapedInBrowser(page, params, deps.scrape)
    );
    const result: FilesLinkPageResult = {
      charset: page.charset,
      fetched: true,
      htmlGzipBase64: yield* containerStep(() => gzipBase64(page.html)),
      pageUrl: page.pageUrl,
      selectors,
      source,
    };
    if (cache && page.cacheable && !renderFailed) {
      yield* Effect.promise(() => writeCached(cache, key, result));
    }
    return result;
  });

/** `linkPage` for async code, throwing what it threw before. */
export const fetchLinkPage = (
  env: LinkPageEnv,
  params: FilesLinkPageParams,
  deps: LinkPageDeps = {}
): Promise<FilesLinkPageResult> => runOpEffect(linkPage(env, params, deps));
