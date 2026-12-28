/**
 * `GET /__site-icons/v1/<host>` on the files host: a site's icon for link
 * cards. Google's favicon service is asked once, server-side, and the icon
 * is kept in R2 and the edge cache, so a browser never tells a third party
 * which sites a person saved. A site with no icon answers 404 and the app
 * shows its globe.
 */
import {
  FILES_SITE_ICON_PATH,
  parseSiteIconPath,
} from "@teak/shared/files/siteIcons";
import { Clock, Data, Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { discardBody, vendorHttpClient } from "../http/safeHttpClient";

const ICON_SIZE = 64;
// An icon is decoration: past this the app shows its globe instead.
const FETCH_TIMEOUT = "4 seconds";
const MAX_ICON_BYTES = 64 * 1024;
const REFRESH_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const BROWSER_CACHE_CONTROL =
  "public, max-age=604800, stale-while-revalidate=2592000";
const MISSING_CACHE_CONTROL = "public, max-age=86400";
const ICON_TYPES = new Set([
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/vnd.microsoft.icon",
  "image/webp",
  "image/x-icon",
]);

export const siteIconKey = (host: string): string =>
  `site-icons/v1/${host}.icon`;

export const isSiteIconPath = (pathname: string): boolean =>
  pathname.startsWith(`${FILES_SITE_ICON_PATH}/`);

/** Google's favicon service could not be reached or answered oddly. */
class SiteIconUnavailable extends Data.TaggedError("SiteIconUnavailable")<{
  readonly cause: unknown;
}> {}

type Fetched =
  | {
      readonly _tag: "Icon";
      readonly bytes: ArrayBuffer;
      readonly type: string;
    }
  | { readonly _tag: "Missing" };

const fetchIcon = Effect.fn("SiteIcons.fetch")(function* (host: string) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .execute(
      HttpClientRequest.get("https://www.google.com/s2/favicons", {
        urlParams: { domain: host, sz: String(ICON_SIZE) },
      })
    )
    .pipe(Effect.mapError((cause) => new SiteIconUnavailable({ cause })));
  if (response.status === 404) {
    yield* discardBody(response);
    return { _tag: "Missing" } as Fetched;
  }
  const type = (response.headers["content-type"] ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  if (response.status !== 200 || !type || !ICON_TYPES.has(type)) {
    yield* discardBody(response);
    return yield* new SiteIconUnavailable({
      cause: `status_${String(response.status)}_${type ?? ""}`,
    });
  }
  const bytes = yield* response.arrayBuffer.pipe(
    Effect.mapError((cause) => new SiteIconUnavailable({ cause }))
  );
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_ICON_BYTES) {
    return yield* new SiteIconUnavailable({ cause: "size" });
  }
  return { _tag: "Icon", bytes, type } as Fetched;
});

const iconResponse = (body: BodyInit, type: string, etag: string) =>
  new Response(body, {
    headers: {
      "Cache-Control": BROWSER_CACHE_CONTROL,
      "Content-Type": type,
      "Cross-Origin-Resource-Policy": "cross-origin",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    },
  });

const missingResponse = () =>
  new Response(null, {
    status: 404,
    headers: { "Cache-Control": MISSING_CACHE_CONTROL },
  });

export interface SiteIconDeps {
  readonly bucket: R2Bucket;
  readonly cache: Cache | null;
  readonly fetch?: typeof globalThis.fetch;
  /**
   * A local stack (`isLocalDevWorker`): never asks Google, so tests don't
   * wait on the internet; every site shows the globe.
   */
  readonly local?: boolean;
  readonly now?: () => number;
  readonly waitUntil: (promise: Promise<unknown>) => void;
}

const fromStore = (stored: R2ObjectBody) =>
  iconResponse(
    stored.body,
    stored.httpMetadata?.contentType ?? "image/png",
    stored.httpEtag
  );

/**
 * The icon for the host in `request`'s path: edge cache, then R2 while
 * it's under 30 days old, then Google (keeping what it sends). When Google
 * can't be reached an older stored icon is still served.
 */
export const handleSiteIconRequest = Effect.fn("SiteIcons.serve")(function* (
  request: Request,
  deps: SiteIconDeps
) {
  const url = new URL(request.url);
  const host = parseSiteIconPath(url.pathname);
  if (!host) {
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const cacheKey = new Request(`${url.origin}${url.pathname}`);
  const { cache } = deps;
  const cached = cache
    ? yield* Effect.promise(() => cache.match(cacheKey))
    : undefined;
  if (cached) {
    return cached;
  }
  const remember = (response: Response): Response => {
    if (cache && (response.status === 200 || response.status === 404)) {
      deps.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  };

  if (deps.local) {
    return new Response(null, {
      status: 404,
      headers: { "Cache-Control": "no-store" },
    });
  }
  const key = siteIconKey(host);
  const stored = yield* Effect.tryPromise(() => deps.bucket.get(key)).pipe(
    Effect.orElseSucceed(() => null)
  );
  const now = deps.now?.() ?? (yield* Clock.currentTimeMillis);
  if (stored && now - stored.uploaded.getTime() < REFRESH_AFTER_MS) {
    return remember(fromStore(stored));
  }

  const fetched = yield* fetchIcon(host).pipe(
    Effect.timeout(FETCH_TIMEOUT),
    Effect.provide(vendorHttpClient(deps.fetch)),
    Effect.result
  );
  if (fetched._tag === "Failure") {
    const { failure } = fetched;
    yield* Effect.logWarning(
      "site icon unavailable",
      failure._tag === "SiteIconUnavailable" ? failure.cause : failure._tag
    );
    // No icon to show for now: the app shows its globe, and asks again
    // next time (nothing keeps this answer).
    return stored
      ? fromStore(stored)
      : new Response(null, {
          status: 404,
          headers: { "Cache-Control": "no-store" },
        });
  }
  if (fetched.success._tag === "Missing") {
    if (stored) {
      deps.waitUntil(deps.bucket.delete(key));
      yield* Effect.promise(() => stored.body.cancel());
    }
    return remember(missingResponse());
  }
  const { bytes, type } = fetched.success;
  if (stored) {
    yield* Effect.promise(() => stored.body.cancel());
  }
  const put = deps.bucket.put(key, bytes, {
    httpMetadata: { contentType: type },
  });
  deps.waitUntil(put);
  const etag = `"${String(bytes.byteLength)}-${String(now)}"`;
  return remember(iconResponse(bytes, type, etag));
});
