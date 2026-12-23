import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { it, runTest } from "@teak/effect-test";
import { PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES } from "@teak/shared/files/pageArchive";
import { Effect } from "effect";
import { decodePng } from "./images/pngPixels";
import {
  captureHtmlScreenshot,
  decodeHtmlParam,
  MAX_RENDER_HTML_BYTES,
  scrapeHtml,
} from "./media/browserRender";
import { launchLocalChrome, localChromeLease } from "./test/chromeTestSupport";
import { failureText } from "./test/effects";
import { runOp } from "./test/opsHarness";
import { FakeBucket } from "./test/testsupport";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

const gzipBase64 = (html: string) =>
  Buffer.from(gzipSync(Buffer.from(html))).toString("base64");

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

let hits: string[] = [];
let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(request) {
      hits.push(new URL(request.url).pathname);
      return new Response("tracked", {
        headers: { "access-control-allow-origin": "*" },
      });
    },
  });
});
afterAll(() => server.stop(true));

describe("browser rendering against a real Chrome", () => {
  it.live(
    "captures a 1280x720 JPEG of offline HTML without loading its resources",
    () =>
      Effect.gen(function* () {
        hits = [];
        const origin = `http://127.0.0.1:${server.port}`;
        const html = `<!doctype html><html><body style="margin:0;background:#1e40af">
      <img src="${origin}/pixel.png">
      <link rel="stylesheet" href="${origin}/style.css">
      <script>fetch("${origin}/fetch").catch(() => {});</script>
      <div class="cookie-banner" style="height:300px;background:#fff">cookies</div>
    </body></html>`;
        const jpeg = yield* captureHtmlScreenshot(localChromeLease, html);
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
        const screenshot = yield* captureHtmlScreenshot(localChromeLease, html);
        // Half size: decodePng refuses more than a megapixel.
        const { pixels, width } = decodePng(
          yield* Effect.promise(() =>
            new Bun.Image(screenshot).resize(640).png().bytes()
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
    "scrapes selectors after inline scripts run, with sockets and network disabled",
    () =>
      Effect.gen(function* () {
        hits = [];
        const origin = `http://127.0.0.1:${server.port}`;
        const html = `<!doctype html><html><head>
      <title>Static title</title>
      <meta property="og:title" content="Card title">
      <meta property="og:image" content="https://cdn.example/cover.jpg">
      <script>
        let socket = "allowed";
        try { new WebSocket("ws://127.0.0.1:${server.port}"); } catch { socket = "blocked"; }
        document.title = "Scripted title (" + socket + ")";
        fetch("${origin}/beacon").catch(() => {});
      </script>
    </head><body><img src="${origin}/img.png"></body></html>`;
        const result = yield* scrapeHtml(localChromeLease, html, [
          "title",
          'meta[property="og:image"]',
          "article h1",
        ]);
        expect(result.selectors).toEqual([
          {
            selector: "title",
            results: [
              {
                html: "Scripted title (blocked)",
                text: "Scripted title (blocked)",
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
        ]);
        expect(hits).toEqual([]);
      }),
    60_000
  );

  it.live(
    "runs operations back to back in one shared browser, each in its own context and still offline",
    () =>
      Effect.gen(function* () {
        hits = [];
        const origin = `http://127.0.0.1:${server.port}`;
        const browser = yield* Effect.acquireRelease(
          Effect.promise(() => launchLocalChrome()),
          (opened) => Effect.promise(() => opened.close())
        );
        let releases = 0;
        const shared = Effect.succeed({
          browser,
          release: Effect.sync(() => {
            releases += 1;
          }),
        });
        const jpeg = yield* captureHtmlScreenshot(
          shared,
          `<body><img src="${origin}/first.png">first</body>`
        );
        const result = yield* scrapeHtml(
          shared,
          `<title>second</title><img src="${origin}/second.png">`,
          ["title"]
        );

        expect(jpegSize(jpeg)).toEqual({ height: 720, width: 1280 });
        expect(result.selectors[0]?.results[0]?.text).toBe("second");
        expect(releases).toBe(2);
        expect(browser.connected).toBe(true);
        expect(browser.browserContexts()).toHaveLength(1);
        expect(hits).toEqual([]);
      }),
    60_000
  );
});

describe("decodeHtmlParam", () => {
  it.live("round-trips gzip-compressed UTF-8 HTML", () =>
    Effect.gen(function* () {
      expect(yield* decodeHtmlParam(gzipBase64("<p>café ☕</p>"))).toBe(
        "<p>café ☕</p>"
      );
    })
  );

  it.live("refuses HTML that inflates past the 2 MiB rendering limit", () =>
    Effect.gen(function* () {
      const bomb = gzipBase64("a".repeat(MAX_RENDER_HTML_BYTES + 1));
      expect(bomb.length).toBeLessThan(10_000);
      expect(yield* failureText(decodeHtmlParam(bomb))).toContain(
        "source_too_large"
      );
    })
  );

  test.each([["not base64 !!"], [""], [42]])(
    "rejects %p as invalid HTML",
    (value) =>
      runTest(
        Effect.gen(function* () {
          expect(yield* failureText(decodeHtmlParam(value))).toContain(
            "invalid_html"
          );
        })
      )
  );
});

describe("rendering operations", () => {
  const source = "users/u/cards/c/file/clip.mp4";
  const destination = "users/u/cards/c/thumbnail/frame.jpg";

  test.each([
    [
      "capture-screenshot",
      { destinationKey: destination, htmlGzipBase64: gzipBase64("<p>x</p>") },
    ],
  ])(
    "%s answers RENDERER_UNAVAILABLE when its binding is missing, so the backend retries",
    (op, params) =>
      runTest(
        Effect.gen(function* () {
          const bucket = new FakeBucket();
          const { body, outcome } = yield* Effect.promise(() =>
            runOp({ BUCKET: bucket as never }, op, params)
          );
          expect(outcome).toBe("RENDERER_UNAVAILABLE");
          expect(body.error?.code).toBe("RENDERER_UNAVAILABLE");
          expect(bucket.objects.has(destination)).toBe(false);
        })
      )
  );

  test.each([
    [
      "capture-screenshot",
      { destinationKey: destination, htmlGzipBase64: gzipBase64("<p>x</p>") },
    ],
  ])(
    "%s answers RENDERER_UNAVAILABLE when Browser Run refuses a new browser",
    (op, params) =>
      runTest(
        Effect.gen(function* () {
          const bucket = new FakeBucket();
          const browserRun = {
            fetch: () =>
              Promise.resolve(
                new Response("Browser time limit exceeded for today", {
                  status: 429,
                })
              ),
          };
          const { body, outcome } = yield* Effect.promise(() =>
            runOp(
              { BROWSER: browserRun, BUCKET: bucket as never } as never,
              op,
              params
            )
          );
          expect(outcome).toBe("RENDERER_UNAVAILABLE");
          expect(body.error).toMatchObject({
            code: "RENDERER_UNAVAILABLE",
            message: "browser_unavailable",
          });
          expect(bucket.objects.has(destination)).toBe(false);
        })
      )
  );

  test.each([
    ["is gone", null, "NOT_FOUND"],
    [
      "is over the size a render may take",
      PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES + 1,
      "PAYLOAD_TOO_LARGE",
    ],
  ])(
    "capture-screenshot declines a saved copy that %s, before opening a browser",
    (_name, size, code) =>
      runTest(
        Effect.gen(function* () {
          const bucket = new FakeBucket();
          const archiveKey = "users/u/cards/c/page-archive/r1-archive.html";
          if (size !== null) {
            yield* Effect.promise(() =>
              bucket.put(archiveKey, new Uint8Array(size))
            );
          }
          let browserCalls = 0;
          const browserRun = {
            fetch: () => {
              browserCalls += 1;
              return Promise.resolve(
                new Response("unexpected", { status: 500 })
              );
            },
          };
          const { outcome } = yield* Effect.promise(() =>
            runOp(
              { BROWSER: browserRun, BUCKET: bucket as never } as never,
              "capture-screenshot",
              { archiveKey, destinationKey: destination }
            )
          );
          expect(outcome).toBe(code);
          expect(browserCalls).toBe(0);
          expect(bucket.objects.has(destination)).toBe(false);
        })
      )
  );

  test.each([
    ["another user's namespace", "users/other/cards/c/thumbnail/frame.jpg"],
    ["a traversal path", "users/u/cards/../../other/x.jpg"],
    ["the source itself", source],
  ])("refuses a destination in %s", (_name, destinationKey) =>
    runTest(
      Effect.gen(function* () {
        const bucket = new FakeBucket();
        yield* Effect.promise(() => bucket.put(source, fixture("fixture.mp4")));
        const { body, outcome } = yield* Effect.promise(() =>
          runOp({ BUCKET: bucket as never }, "extract-video-frame", {
            destinationKey,
            sourceKey: source,
          })
        );
        expect(outcome).toBe("INVALID_INPUT");
        expect(body.error?.message).toBe("invalid_storage_key");
      })
    )
  );
});
