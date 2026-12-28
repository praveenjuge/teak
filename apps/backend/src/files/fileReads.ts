import { cache, exports, WorkerEntrypoint } from "cloudflare:workers";
import {
  FILES_IMAGE_PATH,
  parseFilesImagePath,
} from "@teak/shared/files/images";
import { FILES_CACHE_MAX_AGE_SECONDS } from "@teak/shared/files/storage";
import { FILES_PREPARED_PATH } from "@teak/shared/text/preparedText";
import { Effect } from "effect";
import { fromPromise, runEntryPoint } from "../boundary/entry";
import { gatedEnv } from "../deletionGate/deletionGate";
import { handleImageRequest } from "../images/imageTransform";
import type { CoreEnv, Env } from "../index";
import { preparedTextOf } from "../preparedText/read";
import { nowInSeconds } from "../protocol";
import { fileCacheTag, setFileReadsLookup } from "../storage/fileCache";
import {
  applyObjectHeaders,
  cancelBody,
  decodeObjectKey,
  EDGE_CACHE_MAX_BYTES,
  frozenAnd,
  noStore,
  PARTIAL_OR_CONDITIONAL,
  preparedTextResponse,
  signedObjectRefusal,
} from "./responses";

/** Longest a cached copy lives: the signed link's own lifetime, at most. */
const cachedLifetimeSeconds = (url: URL, nowSeconds: number): number => {
  const expiresAt = Number(url.searchParams.get("exp"));
  const left = Number.isFinite(expiresAt) ? expiresAt - nowSeconds : 0;
  return Math.max(0, Math.min(left, FILES_CACHE_MAX_AGE_SECONDS));
};

/**
 * Marks a `FileReads` answer for Workers Cache: a 200 is kept, tagged with
 * its object, for no longer than its link is valid; anything else is not.
 * Browsers still see the `private` Cache-Control the answer carries.
 */
const forWorkersCache = Effect.fnUntraced(function* (
  response: Response,
  url: URL,
  key: string,
  vary?: string
) {
  const lifetime = cachedLifetimeSeconds(url, yield* nowInSeconds);
  const headers = new Headers(response.headers);
  if (response.status !== 200 || lifetime <= 0) {
    headers.set("Cache-Control", "no-store");
  } else {
    headers.set(
      "Cloudflare-CDN-Cache-Control",
      `public, max-age=${String(lifetime)}`
    );
    headers.set("Cache-Tag", yield* fileCacheTag(key));
    if (vary) {
      headers.set("Vary", vary);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
});

/**
 * One `FileReads` request: a whole signed file or thumbnail, read fresh from
 * R2 on a Workers Cache miss. Conditional headers are left to the cache,
 * which answers them from the full copy it keeps.
 */
const serveCachedRead = Effect.fnUntraced(function* (
  incoming: Request,
  env: CoreEnv,
  ctx: ExecutionContext
) {
  const url = new URL(incoming.url);
  if (incoming.method.toUpperCase() !== "GET") {
    return noStore(405);
  }
  const headers = new Headers(incoming.headers);
  for (const name of PARTIAL_OR_CONDITIONAL) {
    headers.delete(name);
  }
  const request = new Request(incoming.url, { method: "GET", headers });

  if (url.pathname.startsWith(`${FILES_IMAGE_PATH}/`)) {
    const imageKey = parseFilesImagePath(url.pathname)?.key;
    if (!imageKey) {
      return noStore(404);
    }
    const image = yield* fromPromise(() =>
      handleImageRequest(request, env, fetch, undefined, ctx, null)
    );
    return yield* forWorkersCache(image, url, imageKey, "Accept");
  }

  if (url.pathname.startsWith(`${FILES_PREPARED_PATH}/`)) {
    const prepared = preparedTextOf(url);
    if (!prepared) {
      return noStore(404);
    }
    const refused = yield* signedObjectRefusal(env, url, prepared.key);
    return (
      refused ??
      (yield* forWorkersCache(
        yield* preparedTextResponse(env, prepared),
        url,
        prepared.key
      ))
    );
  }

  const key = decodeObjectKey(url.pathname);
  if (!key || key.includes("\0")) {
    return noStore(404);
  }
  const refusal = yield* signedObjectRefusal(env, url, key);
  if (refusal) {
    return refusal;
  }
  const [frozen, object] = yield* frozenAnd(
    env,
    key,
    fromPromise(() => env.BUCKET.get(key))
  );
  if (frozen || !object) {
    yield* cancelBody(object);
    return noStore(404);
  }
  const responseHeaders = new Headers();
  applyObjectHeaders(
    responseHeaders,
    request,
    key,
    object.httpMetadata,
    object.httpEtag,
    object.size
  );
  const response = new Response(object.body, { headers: responseHeaders });
  return object.size > EDGE_CACHE_MAX_BYTES
    ? response
    : yield* forWorkersCache(response, url, key);
});

setFileReadsLookup(
  () => (exports as unknown as { FileReads?: unknown } | null)?.FileReads
);

/**
 * Signed file and thumbnail GETs with Workers Cache in front (wrangler.jsonc
 * `exports`): a hit never runs this. Only this Worker reaches it, through
 * `ctx.exports` after the default entrypoint checked the link's signature.
 * `purge` drops cached copies by tag, which only works from here.
 */
export class FileReads extends WorkerEntrypoint<Env> {
  override fetch(request: Request): Promise<Response> {
    return runEntryPoint(
      { ctx: this.ctx, env: this.env },
      serveCachedRead(request, gatedEnv(this.env), this.ctx)
    );
  }

  purge(tags: string[]): Promise<void> {
    const ctx = this.ctx;
    return runEntryPoint(
      { ctx: this.ctx, env: this.env },
      Effect.gen(function* () {
        const purger = ctx.cache ?? cache;
        const result = yield* fromPromise(() => purger.purge({ tags }));
        if (!result.success) {
          return yield* Effect.die(
            new Error(
              `cache_purge_failed: ${result.errors.map((error) => error.message).join("; ")}`
            )
          );
        }
      })
    );
  }
}
