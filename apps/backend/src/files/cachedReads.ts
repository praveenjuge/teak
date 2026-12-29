import {
  FILES_IMAGE_PATH,
  FILES_IMAGE_WIDTH_PARAM,
} from "@teak/shared/files/images";
import { Effect, Fiber, Semaphore } from "effect";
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

const unread = ({ body }: Response) =>
  body ? Effect.ignore(Effect.tryPromise(() => body.cancel())) : Effect.void;

/**
 * A range from the kept copy or from `direct`, whichever answers first: asking
 * the cache in vain takes about as long as the read itself. A player asks for
 * the start first, so that is when the copy is made for its next ranges.
 */
export const cachedRange = Effect.fnUntraced(function* <R>(
  reads: CachedFileReads,
  request: Request,
  direct: Effect.Effect<Response, never, R>,
  ctx: Pick<ExecutionContext, "waitUntil">
) {
  const range = request.headers.get("range") ?? "";
  const read = yield* Effect.forkDetach(direct);
  const kept = yield* Effect.forkDetach(cachedRead(reads, request, range));
  const first = yield* Effect.raceFirst(
    Fiber.join(read),
    Effect.flatMap(Fiber.join(kept), (answer) =>
      answer.status === 206 ? Effect.succeed(answer) : Fiber.join(read)
    )
  );
  const dropped = (fiber: Fiber.Fiber<Response>) =>
    Effect.tap(Fiber.join(fiber), (answer) =>
      answer === first ? Effect.void : unread(answer)
    );
  const rest = Effect.gen(function* () {
    const { status } = yield* dropped(kept);
    if (status === NO_COPY_STATUS && range.startsWith("bytes=0-")) {
      yield* fillCopy(reads, new Request(request.url));
    }
  }).pipe(
    Effect.catchCause(() => Effect.logWarning("[backend] file copy not kept")),
    Effect.andThen(Effect.ignoreCause(dropped(read)))
  );
  ctx.waitUntil(Effect.runPromise(rest));
  return first;
});

/** What a browser on a sharp screen shows of a picture: its tile, then itself. */
const TILE = {
  rendition: "grid",
  suffix: `&${FILES_IMAGE_WIDTH_PARAM}=384`,
} as const;
const DETAIL = { rendition: "detail", suffix: "" } as const;
const WARM_TIMEOUT = "30 seconds";
const WARM_QUEUE = 4;
const oneAtATime = Semaphore.makeUnsafe(1);
let warming = 0;

/**
 * Makes a new picture's usual sizes ahead of its first view, in the cache
 * only. Best effort: a view makes any that is missing. One picture at a time,
 * and most of a large import is left out, so the pictures a page is waiting
 * for don't queue behind it.
 */
export const warmPicture = Effect.fn("files.warmPicture")(
  function* (env: ReadEnv, key: string, contentType: string | undefined) {
    const reads = readable(fileReadsNow());
    // An SVG's sizes are drawn in a container, so they wait to be asked for.
    if (
      !(reads && contentType?.startsWith("image/")) ||
      contentType === "image/svg+xml" ||
      warming >= WARM_QUEUE
    ) {
      return;
    }
    warming += 1;
    yield* Effect.forEach(
      // An open GIF plays its original.
      contentType === "image/gif" ? [TILE] : [TILE, DETAIL],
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
        })
    ).pipe(
      Effect.timeout(WARM_TIMEOUT),
      oneAtATime.withPermits(1),
      Effect.ensuring(
        Effect.sync(() => {
          warming -= 1;
        })
      )
    );
  },
  Effect.catchCause(() => Effect.logWarning("[backend] picture not warmed"))
);
