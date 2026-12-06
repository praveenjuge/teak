import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { PhotonImage } from "@cf-wasm/photon";
import { PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES } from "@teak/files-protocol";
import {
  captureHtmlScreenshot,
  decodeHtmlParam,
  MAX_RENDER_HTML_BYTES,
  scrapeHtml,
} from "./media/browserRender";
import { launchLocalChrome, localChromeLease } from "./test/chromeTestSupport";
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
  test("captures a 1280x720 JPEG of offline HTML without loading its resources", async () => {
    hits = [];
    const origin = `http://127.0.0.1:${server.port}`;
    const html = `<!doctype html><html><body style="margin:0;background:#1e40af">
      <img src="${origin}/pixel.png">
      <link rel="stylesheet" href="${origin}/style.css">
      <script>fetch("${origin}/fetch").catch(() => {});</script>
      <div class="cookie-banner" style="height:300px;background:#fff">cookies</div>
    </body></html>`;
    const jpeg = await captureHtmlScreenshot(localChromeLease, html);
    expect(jpeg[0]).toBe(0xff);
    expect(jpeg[1]).toBe(0xd8);
    expect(jpegSize(jpeg)).toEqual({ height: 720, width: 1280 });
    expect(hits).toEqual([]);
  }, 60_000);

  test("keeps a page's own body margin and padding, so centered content stays centered", async () => {
    // Like example.com: a narrow body centered with `margin: auto`, pushed
    // down by its padding.
    const html = `<!doctype html><html style="background:#1e40af"><body
      style="width:400px;height:100px;margin:0 auto;padding-top:200px;background:#dc2626">
    </body></html>`;
    const image = PhotonImage.new_from_byteslice(
      await captureHtmlScreenshot(localChromeLease, html)
    );
    const pixels = image.get_raw_pixels();
    const width = image.get_width();
    image.free();
    const isRed = (x: number, y: number) => {
      const at = (y * width + x) * 4;
      return (pixels[at] as number) > 180 && (pixels[at + 2] as number) < 90;
    };
    expect(isRed(20, 20)).toBe(false);
    expect(isRed(640, 250)).toBe(true);
  }, 60_000);

  test("scrapes selectors after inline scripts run, with sockets and network disabled", async () => {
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
    const result = await scrapeHtml(localChromeLease, html, [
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
  }, 60_000);

  test("runs operations back to back in one shared browser, each in its own context and still offline", async () => {
    hits = [];
    const origin = `http://127.0.0.1:${server.port}`;
    const browser = await launchLocalChrome();
    let releases = 0;
    const shared = () =>
      Promise.resolve({
        browser,
        release: () => {
          releases += 1;
          return Promise.resolve();
        },
      });
    try {
      const jpeg = await captureHtmlScreenshot(
        shared,
        `<body><img src="${origin}/first.png">first</body>`
      );
      const result = await scrapeHtml(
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
    } finally {
      await browser.close();
    }
  }, 60_000);
});

describe("decodeHtmlParam", () => {
  test("round-trips gzip-compressed UTF-8 HTML", async () => {
    expect(await decodeHtmlParam(gzipBase64("<p>café ☕</p>"))).toBe(
      "<p>café ☕</p>"
    );
  });

  test("refuses HTML that inflates past the 2 MiB rendering limit", async () => {
    const bomb = gzipBase64("a".repeat(MAX_RENDER_HTML_BYTES + 1));
    expect(bomb.length).toBeLessThan(10_000);
    await expect(decodeHtmlParam(bomb)).rejects.toThrow("source_too_large");
  });

  test.each([["not base64 !!"], [""], [42]])(
    "rejects %p as invalid HTML",
    async (value) => {
      await expect(decodeHtmlParam(value)).rejects.toThrow("invalid_html");
    }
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
    async (op, params) => {
      const bucket = new FakeBucket();
      const { body, status } = await runOp(
        { BUCKET: bucket as never },
        op,
        params
      );
      expect(status).toBe(503);
      expect(body.error?.code).toBe("RENDERER_UNAVAILABLE");
      expect(bucket.objects.has(destination)).toBe(false);
    }
  );

  test.each([
    [
      "capture-screenshot",
      { destinationKey: destination, htmlGzipBase64: gzipBase64("<p>x</p>") },
    ],
  ])(
    "%s answers RENDERER_UNAVAILABLE when Browser Run refuses a new browser",
    async (op, params) => {
      const bucket = new FakeBucket();
      const browserRun = {
        fetch: () =>
          Promise.resolve(
            new Response("Browser time limit exceeded for today", {
              status: 429,
            })
          ),
      };
      const { body, status } = await runOp(
        { BROWSER: browserRun, BUCKET: bucket as never } as never,
        op,
        params
      );
      expect(status).toBe(503);
      expect(body.error).toMatchObject({
        code: "RENDERER_UNAVAILABLE",
        message: "browser_unavailable",
      });
      expect(bucket.objects.has(destination)).toBe(false);
    }
  );

  test.each([
    ["is gone", null, 404, "NOT_FOUND"],
    [
      "is over the size a render may take",
      PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES + 1,
      413,
      "PAYLOAD_TOO_LARGE",
    ],
  ])(
    "capture-screenshot declines a saved copy that %s, before opening a browser",
    async (_name, size, expectedStatus, code) => {
      const bucket = new FakeBucket();
      const archiveKey = "users/u/cards/c/page-archive/r1-archive.html";
      if (size !== null) {
        await bucket.put(archiveKey, new Uint8Array(size));
      }
      let browserCalls = 0;
      const browserRun = {
        fetch: () => {
          browserCalls += 1;
          return Promise.resolve(new Response("unexpected", { status: 500 }));
        },
      };
      const { body, status } = await runOp(
        { BROWSER: browserRun, BUCKET: bucket as never } as never,
        "capture-screenshot",
        { archiveKey, destinationKey: destination }
      );
      expect(status).toBe(expectedStatus);
      expect(body.error?.code).toBe(code);
      expect(browserCalls).toBe(0);
      expect(bucket.objects.has(destination)).toBe(false);
    }
  );

  test.each([
    ["another user's namespace", "users/other/cards/c/thumbnail/frame.jpg"],
    ["a traversal path", "users/u/cards/../../other/x.jpg"],
    ["the source itself", source],
  ])("refuses a destination in %s", async (_name, destinationKey) => {
    const bucket = new FakeBucket();
    await bucket.put(source, fixture("fixture.mp4"));
    const { body, status } = await runOp(
      { BUCKET: bucket as never },
      "extract-video-frame",
      { destinationKey, sourceKey: source }
    );
    expect(status).toBe(400);
    expect(body.error?.message).toBe("invalid_storage_key");
  });
});
