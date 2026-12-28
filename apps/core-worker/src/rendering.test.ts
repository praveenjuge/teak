import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect, Exit, Result, Scope } from "effect";
import { decodePng } from "./images/pngPixels";
import {
  captureHtmlScreenshot,
  type QuickActions,
  scrapeHtml,
} from "./media/browserRender";
import { localBrowserRun } from "./test/localBrowserRun";

const jpegSize = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 9 < bytes.length) {
    const marker = bytes[offset + 1] as number;
    if (marker >= 0xc0 && marker <= 0xc2) {
      return {
        height: view.getUint16(offset + 5),
        width: view.getUint16(offset + 7),
      };
    }
    offset += 2 + view.getUint16(offset + 2);
  }
  return null;
};

/**
 * Set to a public https address whose requests are passed on to port 8917, the
 * rendering tests run on Cloudflare's own browsers, through the signed-in
 * Wrangler. Browser Run is refused by trycloudflare.com addresses.
 */
const REMOTE_ORIGIN = process.env.TEAK_TEST_BROWSER_RUN_ORIGIN;
/** Time for a request passed on from there to arrive. */
const settle = Effect.sleep(REMOTE_ORIGIN ? 8000 : 0);

let origin = "";
const scope = Effect.runSync(Scope.make());
let browser: QuickActions;
let hits: string[] = [];
let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    port: REMOTE_ORIGIN ? 8917 : 0,
    fetch(request) {
      hits.push(new URL(request.url).pathname);
      return new Response("tracked", {
        headers: { "access-control-allow-origin": "*" },
      });
    },
  });
  origin = REMOTE_ORIGIN ?? `http://127.0.0.1:${server.port}`;
  return Effect.runPromise(
    localBrowserRun(Boolean(REMOTE_ORIGIN)).pipe(
      Scope.provide(scope),
      Effect.tap((started) =>
        Effect.sync(() => {
          browser = started;
        })
      )
    )
  );
}, 120_000);
afterAll(() => {
  server.stop(true);
  return Effect.runPromise(Scope.close(scope, Exit.void));
});

describe("browser rendering with Quick Actions on a real Chrome", () => {
  it.live(
    "captures a 1280x720 JPEG of offline HTML without loading its resources",
    () =>
      Effect.gen(function* () {
        hits = [];
        const html = `<!doctype html><html><body style="margin:0;background:#1e40af">
      <img src="${origin}/pixel.png">
      <link rel="stylesheet" href="${origin}/style.css">
      <script>fetch("${origin}/fetch").catch(() => {});</script>
      <div class="cookie-banner" style="height:300px;background:#fff">cookies</div>
    </body></html>`;
        const jpeg = yield* captureHtmlScreenshot(browser, html);
        expect(jpeg[0]).toBe(0xff);
        expect(jpeg[1]).toBe(0xd8);
        expect(jpegSize(jpeg)).toEqual({ height: 720, width: 1280 });
        expect(hits).toEqual([]);
      }),
    60_000
  );

  it.live(
    "keeps a page's own body margin and padding, so centered content stays centered",
    () =>
      Effect.gen(function* () {
        const html = `<!doctype html><html style="background:#1e40af"><body
      style="width:400px;height:100px;margin:0 auto;padding-top:200px;background:#dc2626">
    </body></html>`;
        const screenshot = yield* captureHtmlScreenshot(browser, html);
        // Half size: decodePng refuses more than a megapixel.
        const { pixels, width } = Result.getOrThrow(
          decodePng(
            yield* Effect.promise(() =>
              new Bun.Image(screenshot).resize(640).png().bytes()
            )
          )
        );
        const isRed = (x: number, y: number) => {
          const at = (y * width + x) * 4;
          return (
            (pixels[at] as number) > 180 && (pixels[at + 2] as number) < 90
          );
        };
        expect(isRed(10, 10)).toBe(false);
        expect(isRed(320, 125)).toBe(true);
      }),
    60_000
  );

  it.live(
    "scrapes selectors after inline scripts run, skipping one that isn't valid",
    () =>
      Effect.gen(function* () {
        hits = [];
        const html = `<!doctype html><html><head>
      <title>Static title</title>
      <meta property="og:title" content="Card title">
      <meta property="og:image" content="https://cdn.example/cover.jpg">
      <script>
        document.title = "Scripted title";
        new WebSocket("${origin.replace("http", "ws")}/socket");
        fetch("${origin}/beacon").catch(() => {});
      </script>
    </head><body><img src="${origin}/img.png"></body></html>`;
        const result = yield* scrapeHtml(browser, html, [
          "title",
          'meta[property="og:image"]',
          "article h1",
          "a[[",
        ]);
        expect(result.selectors).toEqual([
          {
            selector: "title",
            results: [
              {
                html: "Scripted title",
                text: "Scripted title",
              },
            ],
          },
          {
            selector: 'meta[property="og:image"]',
            results: [
              {
                attributes: [
                  { name: "property", value: "og:image" },
                  { name: "content", value: "https://cdn.example/cover.jpg" },
                ],
              },
            ],
          },
          { selector: "article h1", results: [] },
          { selector: "a[[", results: [] },
        ]);
        expect(hits).toEqual([]);
      }),
    60_000
  );

  // The ways out of a page, with the paths a page that isn't stopped reaches.
  // Aborting a page's requests alone doesn't stop the last four kinds.
  const waysOut: [string, string[], (http: string, ws: string) => string][] = [
    [
      "resources",
      ["css", "frame", "img", "object", "preload", "video"],
      (http) => `<link rel="stylesheet" href="${http}/css">
        <link rel="preload" as="image" href="${http}/preload">
        <img src="${http}/img"><iframe src="${http}/frame"></iframe>
        <object data="${http}/object"></object><video src="${http}/video"></video>`,
    ],
    [
      "requests from scripts",
      ["beacon", "events", "fetch", "worker"],
      (http) => `<script>
        fetch("${http}/fetch", { keepalive: true, mode: "no-cors" });
        navigator.sendBeacon("${http}/beacon", "x");
        new EventSource("${http}/events");
        const code = 'fetch("${http}/worker", { mode: "no-cors" })';
        new Worker(URL.createObjectURL(new Blob([code])));
      </script>`,
    ],
    [
      "a refresh",
      ["refresh"],
      (http) => `<meta http-equiv="refresh" content="0;url=${http}/refresh">`,
    ],
    [
      "a navigation",
      ["top"],
      (http) => `<script>top.location = "${http}/top";</script>`,
    ],
    [
      "sockets, also from frames and workers",
      ["blank", "data", "page", "srcdoc", "worker"],
      (_http, ws) => `<iframe id="blank"></iframe>
        <iframe srcdoc="<script>new WebSocket('${ws}/srcdoc')</script>"></iframe>
        <iframe src="data:text/html,<script>new WebSocket('${ws}/data')</script>"></iframe>
        <script>
          new WebSocket("${ws}/page");
          const code = 'new WebSocket("${ws}/worker")';
          new Worker(URL.createObjectURL(new Blob([code])));
          new blank.contentWindow.WebSocket("${ws}/blank");
        </script>`,
    ],
    [
      "a prefetch",
      ["prefetch"],
      (http) => `<link rel="prefetch" href="${http}/prefetch">`,
    ],
    [
      "prerendered pages",
      // Cloudflare's browsers don't prerender from a page given as HTML.
      REMOTE_ORIGIN ? [] : ["prerender"],
      (http) => `<script type="speculationrules">
        {"prerender":[{"source":"list","urls":["${http}/prerender"]}]}
      </script>`,
    ],
    [
      "new windows",
      ["form", "link", "open"],
      (http) => `<a id="link" target="_blank" href="${http}/link">x</a>
        <form id="form" target="_blank" action="${http}/form"></form>
        <script>link.click(); form.submit(); window.open("${http}/open");</script>`,
    ],
  ];

  // Long enough for a page that isn't stopped to reach the server.
  const lingering = (): QuickActions => ({
    quickAction: (action: string, options: object) =>
      browser.quickAction(action as "screenshot", {
        ...options,
        waitForTimeout: REMOTE_ORIGIN ? 3000 : 1000,
      }),
  });

  test.each(waysOut)(
    "keeps %s off the network",
    (_name, paths, wayOut) =>
      runTest(
        Effect.gen(function* () {
          const html = `<!doctype html><title>Offline</title>${wayOut(origin, origin.replace("http", "ws"))}`;

          hits = [];
          yield* Effect.promise(() =>
            lingering().quickAction("content", { html })
          );
          yield* settle;
          expect(hits).toEqual(
            expect.arrayContaining(paths.map((path) => `/${path}`))
          );

          hits = [];
          yield* captureHtmlScreenshot(lingering(), html);
          // A page that navigates away has no answer; it still loads nothing.
          yield* Effect.exit(scrapeHtml(lingering(), html, ["title"]));
          yield* settle;
          expect(hits).toEqual([]);
        })
      ),
    60_000
  );

  it.live(
    "captures a saved copy near the size limit, with characters past Latin-1",
    () =>
      Effect.gen(function* () {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><!--${"x".repeat(3_000_000)}--></svg>`;
        const image = `<img src="data:image/svg+xml;base64,${btoa(svg)}">`;
        const html = `<!doctype html><style>p::before{content:"’";}</style><p>☕</p>${image.repeat(5)}`;
        expect(html.length).toBeGreaterThan(20_000_000);
        const jpeg = yield* captureHtmlScreenshot(browser, html);
        expect(jpegSize(jpeg)).toEqual({ height: 720, width: 1280 });
      }),
    60_000
  );

  it.live(
    "refuses an answer the page made up",
    () =>
      Effect.gen(function* () {
        const forged = `<script>parent.postMessage('[[{"text":7}]]', "*")</script>`;
        expect(
          Exit.isFailure(
            yield* Effect.exit(scrapeHtml(browser, forged, ["title"]))
          )
        ).toBe(true);
      }),
    60_000
  );
});
