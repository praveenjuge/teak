import { Effect, Result } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import {
  FETCHER_ARCHIVE_HEADERS,
  FETCHER_ARCHIVE_PATH,
  FETCHER_ARTICLE_PATH,
  FETCHER_HOP_PATH,
  FETCHER_HOP_RESPONSE_HEADERS,
  FETCHER_JOB_HEADER,
  type FetcherArchiveJob,
  type FetcherArticleJob,
} from "../fetcher/src/protocol";
import { discardBody, vendorHttpClientLayer } from "../src/http/safeHttpClient";
import { rendererUnavailable } from "../src/media/mediaRenderer";
import { parseArticleEffect } from "../src/pageArchive/articleParse";
import { pageArchive } from "../src/pageArchive/inline";

// The link fetcher Container on the E2E stack, which has no Containers. It
// answers like the missing Container (busy, `container_missing`) except for a
// hop to `http://<any address>/teak-e2e-forward/<port>/<path>`, which it
// makes to `http://127.0.0.1:<port>/<path>`: a server the spec runs. The
// Worker's own checks (the URL's structure, its address, redirects) run as
// deployed; only the Container's network request is stood in for. Its jobs
// (`/archive-page`, `/extract-article`) run the same builders the Container
// does, here, without fetching a page's assets.

export const E2E_FORWARD_SEGMENT = "teak-e2e-forward";

export const e2eForwardTarget = (url: string): string | null => {
  const parsedResult = Result.try(() => new URL(url));
  if (Result.isFailure(parsedResult)) {
    return null;
  }
  const parsed: URL = parsedResult.success;
  const match = new RegExp(
    `^/${E2E_FORWARD_SEGMENT}/(\\d{2,5})(/.*)?$`,
    "u"
  ).exec(parsed.pathname);
  if (!match) {
    return null;
  }
  return `http://127.0.0.1:${match[1]}${match[2] ?? "/"}${parsed.search}`;
};

const containerMissing = () => rendererUnavailable("container_missing");

const jobOf = <A>(request: Request) =>
  Effect.try(
    () => JSON.parse(request.headers.get(FETCHER_JOB_HEADER) ?? "") as A
  ).pipe(Effect.orElseSucceed(() => null));

const invalidRequest = () =>
  Response.json({ error: "invalid_request" }, { status: 400 });

/** Every asset of a page, which the fake never fetches. */
const noAsset = () => Effect.runPromise(Effect.succeed(null));

/** `/archive-page`: the gzipped page's saved copy, its assets left out. */
const archiveJob = (request: Request) =>
  Effect.gen(function* () {
    const job = yield* jobOf<FetcherArchiveJob>(request);
    if (!job) {
      return invalidRequest();
    }
    const html = yield* Effect.tryPromise(() =>
      new Response(
        request.body?.pipeThrough(new DecompressionStream("gzip"))
      ).text()
    ).pipe(Effect.orElseSucceed(() => null));
    if (html === null) {
      return Response.json(
        { error: "skipped", reason: "invalid_page" },
        { status: 422 }
      );
    }
    const archive = yield* pageArchive({
      capturedAt: job.capturedAt,
      deadline: Date.now() + job.timeoutMs,
      fetchAsset: noAsset,
      fetchText: noAsset,
      html,
      pageUrl: job.pageUrl,
      source: job.source,
    });
    return new Response(archive.html, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        [FETCHER_ARCHIVE_HEADERS.baseUrl]: archive.baseUrl,
        [FETCHER_ARCHIVE_HEADERS.kind]: archive.kind,
      },
    });
  });

/** `/extract-article`: the article in the saved copy. */
const articleJob = (request: Request) =>
  Effect.gen(function* () {
    const job = yield* jobOf<FetcherArticleJob>(request);
    if (!job) {
      return invalidRequest();
    }
    const text = yield* Effect.promise(() => request.text());
    return Response.json(
      yield* parseArticleEffect(text, job.pageUrl, job.maxMarkdownChars)
    );
  });

const forward = Effect.fn("forward")(
  function* (request: Request) {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && pathname === FETCHER_ARCHIVE_PATH) {
      return yield* archiveJob(request);
    }
    if (request.method === "POST" && pathname === FETCHER_ARTICLE_PATH) {
      return yield* articleJob(request);
    }
    if (request.method !== "POST" || pathname !== FETCHER_HOP_PATH) {
      return containerMissing();
    }
    const hop = (yield* Effect.tryPromise(() => request.json()).pipe(
      Effect.orElseSucceed(() => null)
    )) as {
      method?: unknown;
      url?: unknown;
    } | null;
    const target =
      typeof hop?.url === "string" ? e2eForwardTarget(hop.url) : null;
    if (!target) {
      return containerMissing();
    }
    const client = yield* HttpClient.HttpClient;
    const opened = yield* Effect.result(
      hop?.method === "HEAD" ? client.head(target) : client.get(target)
    );
    if (Result.isFailure(opened)) {
      return Response.json(
        { error: "skipped", reason: "fetch_failed" },
        { status: 422 }
      );
    }
    const upstream = opened.success;
    yield* discardBody(upstream);
    const headers = new Headers({
      [FETCHER_HOP_RESPONSE_HEADERS.status]: String(upstream.status),
    });
    const location = upstream.headers.location;
    if (location) {
      headers.set(FETCHER_HOP_RESPONSE_HEADERS.location, location);
    }
    return new Response(null, { headers, status: 200 });
  },
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
  Effect.provide(vendorHttpClientLayer)
);

export class FakeLinkFetcher {
  fetch(request: Request): Promise<Response> {
    return Effect.runPromise(forward(request), { signal: request.signal });
  }
}
