import { Effect } from "effect";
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
import { rendererUnavailable } from "../src/media/mediaRenderer";
import { parseArticle } from "../src/pageArchive/articleParse";
import { buildPageArchive } from "../src/pageArchive/inline";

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
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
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
    const archive = yield* Effect.promise(() =>
      buildPageArchive({
        capturedAt: job.capturedAt,
        deadline: Date.now() + job.timeoutMs,
        fetchAsset: noAsset,
        fetchText: noAsset,
        html,
        pageUrl: job.pageUrl,
        source: job.source,
      })
    );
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
      yield* Effect.promise(() =>
        parseArticle(text, job.pageUrl, job.maxMarkdownChars)
      )
    );
  });

export class FakeLinkFetcher {
  async fetch(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && pathname === FETCHER_ARCHIVE_PATH) {
      return Effect.runPromise(archiveJob(request));
    }
    if (request.method === "POST" && pathname === FETCHER_ARTICLE_PATH) {
      return Effect.runPromise(articleJob(request));
    }
    if (
      request.method !== "POST" ||
      new URL(request.url).pathname !== FETCHER_HOP_PATH
    ) {
      return containerMissing();
    }
    const hop = (await request.json().catch(() => null)) as {
      method?: unknown;
      url?: unknown;
    } | null;
    const target =
      typeof hop?.url === "string" ? e2eForwardTarget(hop.url) : null;
    if (!target) {
      return containerMissing();
    }
    let upstream: Response;
    try {
      upstream = await fetch(target, {
        method: hop?.method === "HEAD" ? "HEAD" : "GET",
        redirect: "manual",
      });
    } catch {
      return Response.json(
        { error: "skipped", reason: "fetch_failed" },
        { status: 422 }
      );
    }
    await upstream.body?.cancel().catch(() => undefined);
    const headers = new Headers({
      [FETCHER_HOP_RESPONSE_HEADERS.status]: String(upstream.status),
    });
    const location = upstream.headers.get("location");
    if (location) {
      headers.set(FETCHER_HOP_RESPONSE_HEADERS.location, location);
    }
    return new Response(null, { headers, status: 200 });
  }
}
