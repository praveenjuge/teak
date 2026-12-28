import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect, Fiber } from "effect";
import { createRewriter } from "./html";
import {
  type FetchedAsset,
  PAGE_ARCHIVE_MAX_TEXT_BYTES,
  type PageArchiveDeps,
  pageArchive,
} from "./inline";

const PAGE_URL = "https://example.com/blog/post";
const encode = (text: string) => new TextEncoder().encode(text);
const bytesOf = (size: number, fill = 7) => new Uint8Array(size).fill(fill);

interface Recorded {
  assets: Array<{ kind: string; url: string }>;
  sheets: string[];
}

const fakeDeps = (
  options: {
    assets?: Record<string, FetchedAsset | null>;
    defaultAsset?: (url: string, kind: "font" | "image") => FetchedAsset | null;
    redirects?: Record<string, string>;
    sheets?: Record<string, string | Uint8Array>;
    sheetType?: string;
  } = {}
): PageArchiveDeps & { recorded: Recorded } => {
  const recorded: Recorded = { assets: [], sheets: [] };
  return {
    fetchAsset: (url, kind) => {
      recorded.assets.push({ kind, url });
      if (options.assets && url in options.assets) {
        return Effect.succeed(options.assets[url] ?? null);
      }
      return Effect.succeed(
        options.defaultAsset?.(url, kind) ?? {
          body: bytesOf(16),
          contentType: kind === "font" ? "font/woff2" : "image/png",
          height: 10,
          width: 10,
        }
      );
    },
    fetchText: (url) => {
      recorded.sheets.push(url);
      const sheet = options.sheets?.[url];
      if (sheet === undefined) {
        return Effect.succeed(null);
      }
      return Effect.succeed({
        body: typeof sheet === "string" ? encode(sheet) : sheet,
        contentType: options.sheetType ?? "text/css",
        finalUrl: options.redirects?.[url],
      });
    },
    recorded,
  };
};

const archive = (
  html: string,
  deps: PageArchiveDeps = fakeDeps(),
  extra: Partial<Parameters<typeof pageArchive>[0]> = {}
) =>
  pageArchive({
    capturedAt: Date.UTC(2026, 9, 19),
    html,
    pageUrl: PAGE_URL,
    source: "server",
    ...deps,
    ...extra,
  });

const parse = (html: string) => {
  const found: {
    attributes: Array<{ name: string; tag: string; value: string }>;
    tags: string[];
  } = { attributes: [], tags: [] };
  return createRewriter()
    .on("*", {
      element(element) {
        found.tags.push(element.tagName);
        for (const [name, value] of element.attributes) {
          found.attributes.push({ name, tag: element.tagName, value });
        }
      },
    })
    .transform(new Response(html))
    .text()
    .then(() => found);
};

const HOSTILE_PAGE = `<!doctype html>
<html lang="en"><head>
<meta charset="windows-1252">
<meta http-equiv="refresh" content="0;url=https://evil.example">
<meta http-equiv="Content-Security-Policy" content="img-src https:">
<base href="javascript:alert(1)">
<link rel="preload" href="/app.js" as="script">
<link rel="modulepreload" href="/mod.js">
<link rel="manifest" href="/site.webmanifest">
<script>alert("head")</script>
<title>Hostile</title>
</head>
<body onload="steal()">
<noscript><p>Turn on JavaScript</p><script>alert("noscript")</script></noscript>
<p onclick="steal()" onmouseover="steal()">Read <a href="/other">the other post</a>,
<a href="javascript:alert(1)">a script link</a>, <a href=" JaVaScRiPt:alert(2)">another</a>,
<a href="data:text/html,<script>alert(3)</script>">a document link</a> and
<a href="#notes">the notes</a>.</p>
<iframe src="https://ads.example/frame"></iframe>
<object data="movie.swf"></object><embed src="movie.swf">
<video src="clip.mp4" poster="poster.png"><track src="subs.vtt"></video>
<audio src="song.mp3"></audio>
<portal src="https://example.com/next"></portal>
<template><script>alert("template")</script></template>
<form action="https://collect.example/post" method="post" target="_top">
<input name="q"><button formaction="https://collect.example/other" formtarget="_top">Go</button>
</form>
<svg><script>alert("svg")</script><a xlink:href="javascript:alert(4)"><text>x</text></a></svg>
<img src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Cscript%3Ealert(5)%3C/script%3E%3C/svg%3E" alt="inline svg">
</body></html>`;

describe("buildPageArchive: stripping", () => {
  it.live("leaves no script, handler, frame, media or refresh behind", () =>
    Effect.gen(function* () {
      const result = yield* archive(HOSTILE_PAGE);
      const parsed = yield* Effect.promise(() => parse(result.html));

      expect(result.kind).toBe("full");
      for (const tag of [
        "script",
        "iframe",
        "object",
        "embed",
        "video",
        "audio",
        "track",
        "portal",
        "template",
        "base",
        "link",
      ]) {
        expect(parsed.tags).not.toContain(tag);
      }
      expect(
        parsed.attributes.filter(({ name }) =>
          name.toLowerCase().startsWith("on")
        )
      ).toEqual([]);
      expect(
        parsed.attributes.filter(
          ({ name, value }) =>
            name === "http-equiv" && value.toLowerCase() === "refresh"
        )
      ).toEqual([]);
      expect(result.html.toLowerCase()).not.toContain("javascript:");
      expect(result.html).not.toContain("data:text/html");
      expect(result.html).not.toContain('alert("');
    })
  );

  it.live("makes forms inert", () =>
    Effect.gen(function* () {
      const awaited0 = yield* archive(HOSTILE_PAGE);
      const parsed = yield* Effect.promise(() => parse(awaited0.html));
      const formAttributes = parsed.attributes.filter(
        ({ tag }) => tag === "form" || tag === "button"
      );
      expect(formAttributes.map(({ name }) => name).sort()).toEqual([
        "data-teak-inert",
      ]);
    })
  );
});

describe("buildPageArchive: header", () => {
  it.live(
    "declares UTF-8, the archive's facts and a policy that denies scripts",
    () =>
      Effect.gen(function* () {
        const result = yield* archive(HOSTILE_PAGE);
        const parsed = yield* Effect.promise(() => parse(result.html));
        const metas = parsed.attributes.filter(({ tag }) => tag === "meta");
        expect(
          metas
            .filter(({ name }) => name === "charset")
            .map(({ value }) => value)
        ).toEqual(["utf-8"]);
        const csp = metas.find(
          ({ name, value }) =>
            name === "http-equiv" && value === "Content-Security-Policy"
        );
        expect(csp).toBeDefined();
        expect(result.html).toContain(
          "default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:; media-src 'none'"
        );
        expect(result.html).not.toContain("img-src https:");
      })
  );

  it.live(
    "still opens with the header when the page's only <html> tag is in dropped fallback content or an SVG",
    () =>
      Effect.gen(function* () {
        for (const page of [
          "<!doctype html><p>Hi</p><object data=a.swf><html></object>",
          "<!doctype html><p>Hi</p><video><html></video>",
          "<!doctype html><p>Hi</p><svg><html></html></svg>",
        ]) {
          const result = yield* archive(page);
          expect(
            result.html.startsWith('<!doctype html><meta charset="utf-8">')
          ).toBe(true);
          expect(result.html).toContain(
            `<meta http-equiv="Content-Security-Policy" content="default-src 'none';`
          );
        }
      })
  );

  it.live(
    "escapes a page URL with quotes and markup inside the archive meta",
    () =>
      Effect.gen(function* () {
        const pageUrl = `https://example.com/?q="><script>alert('x')</script>&a=1`;
        const result = yield* archive("<p>Hi</p>", fakeDeps(), {
          pageUrl,
          source: "extension",
        });
        const parsed = yield* Effect.promise(() => parse(result.html));
        expect(parsed.tags).not.toContain("script");
        const content = parsed.attributes.find(
          ({ name, value }) => name === "name" && value === "teak-archive"
        );
        expect(content).toBeDefined();
        const meta = /<meta name="teak-archive" content="([^"]*)">/u.exec(
          result.html
        )?.[1];
        expect(meta).not.toContain("<");
        expect(meta).not.toContain("'");
        expect(
          JSON.parse(
            (meta ?? "")
              .replaceAll("&quot;", '"')
              .replaceAll("&#39;", "'")
              .replaceAll("&lt;", "<")
              .replaceAll("&gt;", ">")
              .replaceAll("&amp;", "&")
          )
        ).toEqual({
          capturedAt: Date.UTC(2026, 9, 19),
          source: "extension",
          url: pageUrl,
        });
      })
  );
});

describe("buildPageArchive: stylesheets and fonts", () => {
  it.live("drops a stylesheet over 4 MiB", () =>
    Effect.gen(function* () {
      const big = `.big{color:red}${" ".repeat(PAGE_ARCHIVE_MAX_TEXT_BYTES + 1 - 15)}`;
      const result = yield* archive(
        `<link rel="stylesheet" href="/big.css"><link rel="stylesheet" href="/ok.css"><p>x</p>`,
        fakeDeps({
          sheets: {
            "https://example.com/big.css": big,
            "https://example.com/ok.css": ".ok{color:blue}",
          },
        })
      );
      expect(result.html).not.toContain(".big{color:red}");
      expect(result.html).toContain(".ok{color:blue}");
    })
  );
});

describe("buildPageArchive: images", () => {
  it.live(
    "never requests a file: image, and leaves a refused one as a placeholder box",
    () =>
      Effect.gen(function* () {
        const deps = fakeDeps({
          assets: { "http://127.0.0.1/secret.png": null },
        });
        const result = yield* archive(
          `<img src="file:///etc/passwd" alt="local"><img src="http://127.0.0.1/secret.png" alt="loopback" width="40" height="30">`,
          deps
        );
        expect(deps.recorded.assets.map(({ url }) => url)).toEqual([
          "http://127.0.0.1/secret.png",
        ]);
        const parsed = yield* Effect.promise(() => parse(result.html));
        const loopback = parsed.attributes.filter(({ tag }) => tag === "img");
        expect(
          loopback.filter(({ name }) => name === "data-teak-dropped")
        ).toHaveLength(2);
        expect(result.html).toContain('alt="loopback" width="40" height="30"');
        expect(result.html).not.toContain("127.0.0.1");
        expect(result.html).not.toContain("file:");
      })
  );
});

describe("buildPageArchive: text-only", () => {
  const hugeCss = `.x{content:"${"x".repeat(1024)}"}`.repeat(64);

  it.live(
    "past the budget with HTML and CSS alone, keeps the title and body text",
    () =>
      Effect.gen(function* () {
        const page = `<html lang="en"><head><title>Long read</title><style>${hugeCss}</style></head>
      <body><h2>Chapter one</h2><p>It was a <a href="/dark">dark</a> night.</p>
      <ul><li>First point</li><li>Second point</li></ul>
      <blockquote>A quote</blockquote><pre>code   kept</pre>
      <div>Loose text in a div</div><script>alert(1)</script></body></html>`;
        const result = yield* archive(page, fakeDeps(), {
          budgetBytes: 32 * 1024,
        });

        expect(result.kind).toBe("text_only");
        expect(result.bytes).toBeLessThanOrEqual(32 * 1024);
        const parsed = yield* Effect.promise(() => parse(result.html));
        expect(parsed.tags).not.toContain("script");
        expect(result.html).toContain("<p>Text-only copy</p>");
        expect(result.html).toContain('<h1 dir="auto">Long read</h1>');
        expect(result.html).toContain('<h2 dir="auto">Chapter one</h2>');
        expect(result.html).toContain(
          'It was a <a href="https://example.com/dark" target="_blank" rel="noopener noreferrer">dark</a> night.'
        );
        expect(result.html).toContain('<li dir="auto">Second point</li>');
        expect(result.html).toContain(
          '<blockquote dir="auto">A quote</blockquote>'
        );
        expect(result.html).toContain('<pre dir="auto">code   kept</pre>');
        expect(result.html).toContain('<p dir="auto">Loose text in a div</p>');
        expect(result.html).not.toContain(".x{content");
        expect(result.html).toContain("default-src 'none'");
      })
  );
});

it.live(
  "interrupting an archive cancels the four active downloads and starts no more",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      let active = 0;
      let canceled = 0;
      const pending = yield* Effect.forkChild(
        archive(
          Array.from(
            { length: 12 },
            (_, index) => `<img src="/${index}.png">`
          ).join(""),
          {
            ...fakeDeps(),
            fetchAsset: () =>
              Effect.gen(function* () {
                active += 1;
                if (active === 4) {
                  yield* Deferred.succeed(started, undefined);
                }
                return yield* Effect.never;
              }).pipe(
                Effect.onInterrupt(() =>
                  Effect.sync(() => {
                    canceled += 1;
                  })
                )
              ),
          }
        ),
        { startImmediately: true }
      );
      yield* Deferred.await(started);
      yield* Fiber.interrupt(pending);
      expect({ active, canceled }).toEqual({ active: 4, canceled: 4 });
    })
);
