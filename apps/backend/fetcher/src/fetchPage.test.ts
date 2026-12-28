import { describe, expect, test } from "bun:test";
import { Effect, Fiber } from "effect";
import type { PinnedFetch } from "../../../../packages/shared/files/ssrf";
import { it, runTest } from "../../../../packages/shared/testing/effectTest";
import { parseLinkPreview } from "../../src/linkPreview/parsing";
import { SCRAPE_ELEMENTS } from "../../src/linkPreview/selectors";
import { buildSelectorResultsFromHtml } from "../../src/protocol/staticHtml";
import { FILES_LINK_PAGE_MAX_BYTES } from "../../src/protocol/linkPage";
import { decodeHtml } from "./fetchPage";
import { makeFetcher } from "./handler";
import { FETCHER_MAX_IN_FLIGHT, type FetcherPageResponse } from "./protocol";

const PUBLIC = "93.184.216.34";
const PAGE = "https://site.example/post";
const SELECTORS = SCRAPE_ELEMENTS.map((element) => element.selector);

const html = (headers: Record<string, string> = {}) => ({
  "content-type": "text/html; charset=utf-8",
  ...headers,
});

const setup = (
  respond: (url: string) => Response | Promise<Response>,
  dns: Record<string, string[]> = { "site.example": [PUBLIC] }
) => {
  const calls: { headers: Headers; url: string }[] = [];
  const pinnedFetch: PinnedFetch = (url, _addresses, init) => {
    calls.push({ headers: new Headers(init.headers), url });
    return Promise.resolve(respond(url));
  };
  const handle = makeFetcher({
    pinnedFetch,
    resolveDns: (hostname) => Promise.resolve(dns[hostname] ?? []),
  });
  const fetchPage = (body: unknown) =>
    handle(
      new Request("http://fetcher/fetch-page", {
        body: JSON.stringify(body),
        method: "POST",
      })
    );
  return { calls, fetchPage, handle };
};

const PAGES: Record<string, string> = {
  "open graph and twitter": `<!doctype html><html><head>
    <title>Fallback title</title>
    <meta property="og:title" content="OG &amp; title">
    <meta property="og:description" content="Desc with &quot;quotes&quot; &#39;and&#39; &#x2014; dash">
    <meta property="og:image" content="/img/cover.png">
    <meta property="og:site_name" content="Site">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:image" content="https://cdn.example/t.jpg">
    <link rel="icon" href="/favicon.ico">
    <link rel="canonical" href="https://site.example/canonical">
  </head><body><p>Hi</p></body></html>`,
  "tags outside head": `<html><body>
    <svg><title>SVG title first</title></svg>
    <script>var s = '<meta property="og:title" content="in a script">';</script>
    <!-- <meta name="description" content="in a comment"> -->
    <meta property="article:published_time" content="2026-10-15T09:00:00Z">
  </body></html>`,
};

it.live("reads a page as long as a long Wikipedia article", () =>
  Effect.gen(function* () {
    const page = `<title>Long read</title><p>${"word ".repeat(600_000)}</p>`;
    const { fetchPage } = setup(() => new Response(page, { headers: html() }));
    const response = yield* fetchPage({ selectors: SELECTORS, url: PAGE });
    expect(response.status).toBe(200);
    const body = (yield* Effect.promise(() =>
      response.json()
    )) as FetcherPageResponse;
    expect(body.html).toHaveLength(page.length);
  })
);

describe("page parsing parity with the shared parser", () => {
  test.each(Object.entries(PAGES))(
    "%s: the same selector results and preview as the shared parser",
    (_name, page) =>
      runTest(
        Effect.gen(function* () {
          const { fetchPage } = setup(
            () => new Response(page, { headers: html() })
          );
          const response = yield* fetchPage({
            selectors: SELECTORS,
            url: PAGE,
          });
          expect(response.status).toBe(200);
          const body = (yield* Effect.promise(() =>
            response.json()
          )) as FetcherPageResponse;
          const sharedSelectors = buildSelectorResultsFromHtml(
            new TextDecoder().decode(new TextEncoder().encode(page)),
            SCRAPE_ELEMENTS
          );
          expect(body.selectors).toEqual(sharedSelectors);
          expect(parseLinkPreview(PAGE, body.selectors)).toEqual(
            parseLinkPreview(PAGE, sharedSelectors)
          );
          expect(body.html).toBe(page);
          expect(body.charset).toBe("utf-8");
          expect(body.pageUrl).toBe(PAGE);
        })
      )
  );
});

describe("fetching", () => {
  test.each([["Cloudflare's 403", 403, { "cf-mitigated": "challenge" }]])(
    "reports %s bot challenge as the site refusing, not a page",
    (_label, status, headers) =>
      runTest(
        Effect.gen(function* () {
          const { fetchPage } = setup(
            () =>
              new Response("<title></title><script>challenge()</script>", {
                headers: html(headers),
                status,
              })
          );
          const response = yield* fetchPage({
            selectors: SELECTORS,
            url: PAGE,
          });
          expect(response.status).toBe(422);
          expect(yield* Effect.promise(() => response.json())).toEqual({
            error: "skipped",
            reason: "http_error",
            status: 403,
          });
        })
      )
  );

  test.each([
    [
      "a private address",
      () => new Response("x", { headers: html() }),
      { "site.example": ["10.0.0.5"] },
      { reason: "blocked_url" },
    ],
    [
      "a redirect to a private address",
      (url: string) =>
        url === PAGE
          ? Response.redirect("https://inside.example/", 302)
          : new Response("x", { headers: html() }),
      { "inside.example": ["127.0.0.1"], "site.example": [PUBLIC] },
      { reason: "blocked_url" },
    ],
    [
      "a PDF",
      () =>
        new Response("%PDF", {
          headers: { "content-type": "application/pdf" },
        }),
      undefined,
      { contentType: "application/pdf", reason: "unsupported_type" },
    ],
    [
      "a body over the limit without a length",
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(FILES_LINK_PAGE_MAX_BYTES + 1));
              controller.close();
            },
          }),
          { headers: html() }
        ),
      undefined,
      { reason: "too_large" },
    ],
    [
      "a redirect loop",
      () => Response.redirect(PAGE, 302),
      undefined,
      { reason: "fetch_failed" },
    ],
  ] as const)("refuses %s with 422", (_label, respond, dns, expected) =>
    runTest(
      Effect.gen(function* () {
        const { fetchPage } = setup(
          respond,
          dns as unknown as Record<string, string[]> | undefined
        );
        const response = yield* fetchPage({ selectors: SELECTORS, url: PAGE });
        expect(response.status).toBe(422);
        expect(yield* Effect.promise(() => response.json())).toEqual({
          error: "skipped",
          ...expected,
        });
      })
    )
  );

  it.live("shares the in-flight limit with asset downloads", () =>
    Effect.gen(function* () {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const { fetchPage } = setup(async () => {
        await held;
        return new Response("<title>x</title>", { headers: html() });
      });
      const running = yield* Effect.replicateEffect(
        Effect.forkChild(
          Effect.suspend(() => fetchPage({ selectors: SELECTORS, url: PAGE })),
          {
            startImmediately: true,
          }
        ),
        FETCHER_MAX_IN_FLIGHT
      );
      const refused = yield* fetchPage({ selectors: SELECTORS, url: PAGE });
      expect(refused.status).toBe(503);
      expect(yield* Effect.promise(() => refused.json())).toEqual({
        error: "busy",
      });
      release();
      for (const response of yield* Fiber.joinAll(running)) {
        expect(response.status).toBe(200);
      }
    })
  );
});

describe("decoding", () => {
  const cp1252 = (prefix: string) =>
    new Uint8Array([
      ...new TextEncoder().encode(prefix),
      0x43,
      0x61,
      0x66,
      0xe9,
      0x20,
      0x96,
      0x20,
      0x6e,
      0x61,
      0xef,
      0x76,
      0x65,
    ]);

  test("uses the Content-Type charset", () => {
    expect(
      decodeHtml(cp1252("<title>"), "text/html; charset=windows-1252")
    ).toEqual({ charset: "windows-1252", html: "<title>Café – naïve" });
  });

  test.each([["a UTF-16 <meta> in ASCII bytes", "text/html"]])(
    "decodes as UTF-8 with %s",
    (label, contentType) => {
      const page =
        label === "a UTF-16 <meta> in ASCII bytes"
          ? '<meta charset="utf-16"><title>Café</title>'
          : "<title>Café</title>";
      expect(decodeHtml(new TextEncoder().encode(page), contentType)).toEqual({
        charset: "utf-8",
        html: page,
      });
    }
  );
});

describe("cacheability", () => {
  test.each([
    [undefined, true],
    ["no-cache", true],
    ["private", false],
    ['private="set-cookie", max-age=60', false],
  ])("Cache-Control %p: cacheable %p", (cacheControl, cacheable) =>
    runTest(
      Effect.gen(function* () {
        const { fetchPage } = setup(
          () =>
            new Response("<title>x</title>", {
              headers: html(
                cacheControl ? { "cache-control": cacheControl } : {}
              ),
            })
        );
        const awaited0 = yield* fetchPage({ selectors: SELECTORS, url: PAGE });
        const body = (yield* Effect.promise(() =>
          awaited0.json()
        )) as FetcherPageResponse;
        expect(body.cacheable).toBe(cacheable);
      })
    )
  );
});
