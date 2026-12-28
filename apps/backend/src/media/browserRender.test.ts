import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { PAGE_ARCHIVE_SCREENSHOT_MAX_BYTES } from "@teak/shared/files/pageArchive";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { failureText } from "../test/effects";
import { runOp } from "../test/opsHarness";
import { FakeBucket } from "../test/testsupport";
import { FILES_LINK_PAGE_MAX_BYTES } from "../protocol/linkPage";
import { decodeHtmlParam } from "./browserRender";

const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));

const gzipBase64 = (html: string) =>
  Buffer.from(gzipSync(Buffer.from(html))).toString("base64");

describe("decodeHtmlParam", () => {
  it.live("round-trips gzip-compressed UTF-8 HTML", () =>
    Effect.gen(function* () {
      expect(yield* decodeHtmlParam(gzipBase64("<p>café ☕</p>"))).toBe(
        "<p>café ☕</p>"
      );
    })
  );

  it.live("takes a page as long as the fetcher does", () =>
    Effect.gen(function* () {
      const page = "a".repeat(3 * 1024 * 1024);
      expect((yield* decodeHtmlParam(gzipBase64(page))).length).toBe(
        page.length
      );
    })
  );

  it.live("refuses HTML that inflates past the page limit", () =>
    Effect.gen(function* () {
      const bomb = gzipBase64("a".repeat(FILES_LINK_PAGE_MAX_BYTES + 1));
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
            quickAction: () =>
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
            quickAction: () => {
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
