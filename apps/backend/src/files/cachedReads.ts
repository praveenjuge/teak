import {
  FILES_IMAGE_PATH,
  FILES_IMAGE_WIDTH_PARAM,
} from "@teak/shared/files/images";
import { Effect } from "effect";
import { imageUrl } from "../backend/cards/fileUrls";
import type { ReadEnv } from "../backend/reads/context";
import { fromPromise } from "../boundary/entry";
import {
  IMAGE_PRESETS_VERSION,
  preferredFormat,
} from "../images/imageTransform";
import { fileReadsNow } from "../storage/fileCache";

// The default entrypoint's side of the `FileReads` cache: which copy a
// request wants, and how it asks for it.

/**
 * Copies outlive deploys (`cross_version_cache` in wrangler.jsonc). Raise this
 * when a stored answer would be wrong under new code: other headers on a file,
 * or prepared text of another shape.
 */
const COPIES_VERSION = "1";

/**
 * Marks a request for part of a file. `FileReads` only sees it when the cache
 * has no copy (a kept copy answers the range itself), and then answers
 * `NO_COPY_STATUS`, so nobody waits for a whole video to read its end.
 */
export const PARTIAL_READ_HEADER = "x-teak-partial-read";
export const NO_COPY_STATUS = 204;

/** The largest file read whole only to have a copy for the next range. */
const FILL_MAX_BYTES = 128 * 1024 * 1024;

export interface CachedFileReads {
  fetch: (
    request: Request,
    init?: { cf?: { cacheKey?: string } }
  ) => Promise<Response>;
}

const readable = (entrypoint: unknown): CachedFileReads | null => {
  const reads = entrypoint as Partial<CachedFileReads> | null | undefined;
  return typeof reads?.fetch === "function" ? (reads as CachedFileReads) : null;
};

/** The `FileReads` entrypoint, when this invocation can reach it. */
export const cachedFileReads = (
  ctx: ExecutionContext
): CachedFileReads | null =>
  readable((ctx as { exports?: { FileReads?: unknown } }).exports?.FileReads);

/**
 * One copy per file and form, whoever's link asks: links are signed anew every
 * day, so `exp` and `sig` stay out. The caller has checked them.
 */
export const copyKeyOf = (url: URL): string => {
  const key = new URLSearchParams({ copies: COPIES_VERSION });
  if (url.pathname.startsWith(`${FILES_IMAGE_PATH}/`)) {
    key.set("presets", IMAGE_PRESETS_VERSION);
  }
  for (const name of ["ct", "cd", FILES_IMAGE_WIDTH_PARAM]) {
    const value = url.searchParams.get(name);
    if (value !== null) {
      key.set(name, value);
    }
  }
  return `${url.pathname}?${key.toString()}`;
};

/** Copies vary by `Accept`, which each browser words its own way. */
const acceptOf = (request: Request): string => {
  const format = preferredFormat(request.headers.get("accept"));
  return format ? `image/${format}` : "*/*";
};

/**
 * Reads a signed file or picture through the cache. Only the headers the answer
 * depends on go along: an `Authorization` would make the cache step aside.
 */
export const cachedRead = (
  reads: CachedFileReads,
  request: Request,
  range?: string
): Effect.Effect<Response> => {
  const url = new URL(request.url);
  const headers = {
    accept: acceptOf(request),
    ...(range ? { range, [PARTIAL_READ_HEADER]: "1" } : {}),
  };
  return fromPromise(() =>
    reads.fetch(new Request(url, { headers }), {
      cf: { cacheKey: copyKeyOf(url) },
    })
  );
};

/** Reads the whole file to its end, so the cache keeps a copy. */
const fillCopy = Effect.fnUntraced(function* (
  reads: CachedFileReads,
  request: Request
) {
  const { body, headers } = yield* cachedRead(reads, request);
  if (!body) {
    return;
  }
  const tooLarge = Number(headers.get("content-length")) > FILL_MAX_BYTES;
  yield* fromPromise(() =>
    tooLarge ? body.cancel() : body.pipeTo(new WritableStream())
  );
});

/**
 * A range cut from the kept copy, or null when there is none. A player asks
 * for the start first, so that is when the copy is made for its next ranges.
 */
export const cachedRange = Effect.fnUntraced(function* (
  reads: CachedFileReads,
  request: Request,
  ctx: Pick<ExecutionContext, "waitUntil">
) {
  const range = request.headers.get("range") ?? "";
  const answer = yield* cachedRead(reads, request, range);
  if (answer.status === 206 || answer.status === 416) {
    return answer;
  }
  const { body } = answer;
  if (body) {
    yield* fromPromise(() => body.cancel());
  }
  if (answer.status === NO_COPY_STATUS && range.startsWith("bytes=0-")) {
    ctx.waitUntil(
      Effect.runPromise(
        fillCopy(reads, new Request(request.url)).pipe(
          Effect.catchCause(() =>
            Effect.logWarning("[backend] file copy not kept")
          )
        )
      )
    );
  }
  return null;
});

/** What a browser on a sharp screen shows of a picture: its tile, then itself. */
const WARM_FORMS = [
  { rendition: "grid", suffix: `&${FILES_IMAGE_WIDTH_PARAM}=384` },
  { rendition: "detail", suffix: "" },
] as const;
const WARM_TIMEOUT = "30 seconds";

/**
 * Makes a new picture's usual sizes ahead of its first view, in the cache
 * only. Best effort: a view makes any that is missing.
 */
export const warmPicture = Effect.fn("files.warmPicture")(
  function* (env: ReadEnv, key: string) {
    const reads = readable(fileReadsNow());
    if (!reads) {
      return;
    }
    yield* Effect.forEach(
      WARM_FORMS,
      ({ rendition, suffix }) =>
        Effect.gen(function* () {
          const url = yield* imageUrl(env, key, rendition);
          if (url) {
            yield* fillCopy(
              reads,
              new Request(`${url}${suffix}`, {
                headers: { accept: "image/avif,image/webp" },
              })
            );
          }
        }),
      { concurrency: 2 }
    );
  },
  Effect.timeout(WARM_TIMEOUT),
  Effect.catchCause(() => Effect.logWarning("[backend] picture not warmed"))
);
