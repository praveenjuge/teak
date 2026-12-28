import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { makeFetcher } from "../../fetcher/src/handler";
import { failed } from "../test/effects";
import { FakeBucket } from "../test/testsupport";
import {
  type EncodeArticleImage,
  extractArticleFromArchive,
  parseExtractArticleParams,
  settleArticle,
} from "./article";
import { parseArticleEffect } from "./articleParse";

const PAGE_URL = "https://site.example/blog/post";
const ARCHIVE_KEY = "users/u1/cards/c1/page-archive/r1-archive.html";

const sentences = (count: number, from = 0) =>
  Array.from(
    { length: count },
    (_, index) =>
      `Sentence ${from + index} explains how careful readers keep their notes.`
  ).join(" ");

const pngDataUri = (seed: string) =>
  `data:image/png;base64,${btoa(`PNG-${seed}-`.repeat(40))}`;

const encodeImage: EncodeArticleImage = ({ body }) =>
  Effect.succeed(body.slice(0, 16));

const page = (body: string, attributes = 'lang="en"') =>
  `<!doctype html><html ${attributes}><head><meta charset="utf-8"><meta name="teak-archive" content="{}"><title>A careful guide to notes - Site</title><style>p{color:red}</style></head><body><header><nav><a href="/">Home</a> <a href="/about">About</a></nav></header>${body}<footer>Copyright</footer></body></html>`;

const extractArticle = (
  html: string,
  pageUrl: string,
  options: { encodeImage?: EncodeArticleImage; maxMarkdownChars?: number } = {}
) =>
  Effect.gen(function* () {
    const awaited0 = yield* parseArticleEffect(
      html,
      pageUrl,
      options.maxMarkdownChars
    );
    return yield* settleArticle(awaited0, options.encodeImage);
  });

const linkFetcher = () => {
  const handle = makeFetcher({
    pinnedFetch: () => Promise.reject(new Error("no network in tests")),
    resolveDns: () => Promise.resolve([]),
  });
  return {
    LINK_FETCHER: {
      get: () => ({
        fetch: (request: Request) => Effect.runPromise(handle(request)),
      }),
      idFromName: (name: string) => name,
    } as unknown as DurableObjectNamespace,
    LINK_FETCHER_INSTANCES: "1",
  };
};

describe("extractArticle", () => {
  it.live(
    "opens a wiki article on its text, with its infobox as facts after the opening",
    () =>
      Effect.gen(function* () {
        const wiki = page(`
      <div id="siteSub" class="noprint">From Wikipedia, the free encyclopedia</div>
      <div id="content"><div class="mw-parser-output">
        <div class="shortdescription noprint" style="display:none">Soup made with tomatoes</div>
        <table class="infobox hrecipe">
          <caption class="infobox-title">Tomato soup</caption>
          <tr><td colspan="2"><a href="/wiki/File:Soup.jpg"><img src="${pngDataUri("soup")}" alt=""></a><div class="infobox-caption">A bowl of it</div></td></tr>
          <tr><th>Type</th><td><a href="/wiki/Soup">Soup</a></td></tr>
          <tr><th>Food energy<br><span>(per 100 g serving)</span></th><td>30 kcal</td></tr>
          <tr><th>Nutritional value</th><td><table class="infobox"><tr><th>Protein</th><td>0.8 g</td></tr><tr><th>Fat</th><td>0.3 g</td></tr></table></td></tr>
          <tr><td colspan="2"><img src="${pngDataUri("logo")}" alt="Commons logo" width="12" height="16"> Media: Tomato soup</td></tr>
        </table>
        <p>LEADMARK <b>Tomato soup</b> is a soup made with tomatoes. ${sentences(10)}</p>
        <h2>History</h2>
        <p>${sentences(12, 20)}</p>
      </div></div>`);
        const result = yield* extractArticle(
          wiki,
          "https://en.wikipedia.org/wiki/Tomato_soup",
          {
            encodeImage,
          }
        );
        if (result.kind !== "article") {
          throw new Error(`expected an article, got ${result.kind}`);
        }
        const { markdown } = result;
        expect(markdown).not.toContain("From Wikipedia");
        expect(markdown).not.toContain("Soup made with tomatoes");
        expect(markdown).not.toContain("| Type |");
        expect(markdown.indexOf("teak-image:0")).toBeLessThan(
          markdown.indexOf("LEADMARK")
        );
        expect(markdown).toContain('"A bowl of it"');
        expect(markdown).not.toContain("Commons logo");
        expect(markdown).not.toContain("teak-image:1");
        const facts = markdown.indexOf("### Tomato soup");
        expect(markdown.indexOf("LEADMARK")).toBeLessThan(facts);
        expect(facts).toBeLessThan(markdown.indexOf("## History"));
        expect(markdown).toContain(
          [
            "### Tomato soup",
            "",
            "- **Type:** Soup",
            "- **Food energy (per 100 g serving):** 30 kcal",
            "- **Nutritional value:** Protein 0.8 g; Fat 0.3 g",
          ].join("\n")
        );
      })
  );

  it.live(
    "turns headings, lists, tables, code, quotes and links into Markdown",
    () =>
      Effect.gen(function* () {
        const html = page(`<article>
      <h1>A careful guide to notes</h1>
      <p class="byline">By Ada Writer</p>
      <p style="color:red">${sentences(12)}</p>
      <h2>Lists</h2>
      <ul><li>first <strong>bold</strong> point</li><li>second <em>soft</em> point</li></ul>
      <ol start="3"><li>third</li><li>fourth</li></ol>
      <p>${sentences(12, 20)} Read <a href="/related">the related post</a>, not <a href="javascript:alert(1)">this</a>.</p>
      <h3>Table</h3>
      <table><tr><td>Name</td><td>Pipe | cell</td></tr><tr><td>Ada</td><td>1</td></tr></table>
      <pre><code class="language-ts">const answer = 42;
console.log(answer);</code></pre>
      <blockquote><p>Quoted wisdom stays quoted.</p></blockquote>
      <p><del>struck</del> words</p>
      <script>alert("no")</script>
      <p>${sentences(10, 40)}</p>
    </article>`);
        const result = yield* extractArticle(html, PAGE_URL, { encodeImage });
        if (result.kind !== "article") {
          throw new Error(`expected an article, got ${result.kind}`);
        }
        const { markdown } = result;
        expect(markdown).toContain("## Lists");
        expect(markdown).toContain("- first **bold** point");
        expect(markdown).toContain("- second _soft_ point");
        expect(markdown).toContain("3. third\n4. fourth");
        expect(markdown).toContain("### Table");
        expect(markdown).toContain(
          "| Name | Pipe \\| cell |\n| --- | --- |\n| Ada | 1 |"
        );
        expect(markdown).toContain(
          "```ts\nconst answer = 42;\nconsole.log(answer);\n```"
        );
        expect(markdown).toContain("> Quoted wisdom stays quoted.");
        expect(markdown).toContain("~~struck~~ words");
        expect(markdown).toContain(
          "[the related post](https://site.example/related)"
        );
        expect(markdown).not.toContain("javascript:");
        expect(markdown).not.toContain("alert");
        expect(markdown).not.toContain("Home");
        expect(markdown).not.toContain("Copyright");
        expect(result.byline).toBe("By Ada Writer");
        expect(result.lang).toBe("en");
        expect(result.truncated).toBe(false);
        expect(result.wordCount).toBeGreaterThan(300);
        expect(result.images).toEqual([]);
      })
  );

  it.live("a page with under 120 words is not an article", () =>
    Effect.gen(function* () {
      const result = yield* extractArticle(
        page(`<article><h1>Short</h1><p>${sentences(10)}</p></article>`),
        PAGE_URL
      );
      expect(result).toEqual({
        kind: "none",
        reason: "too_short",
        wordCount: expect.any(Number),
      });
      expect(result.kind === "none" && result.wordCount).toBeLessThan(120);
    })
  );

  it.live(
    "Markdown past the cap is cut at a paragraph and marked truncated",
    () =>
      Effect.gen(function* () {
        const paragraphs = Array.from(
          { length: 30 },
          (_, index) => `<p>${sentences(8, index * 10)}</p>`
        ).join("");
        const result = yield* extractArticle(
          page(`<article><h1>Long</h1>${paragraphs}</article>`),
          PAGE_URL,
          { maxMarkdownChars: 4000 }
        );
        if (result.kind !== "article") {
          throw new Error("expected an article");
        }
        expect(result.truncated).toBe(true);
        expect(result.markdown.length).toBeLessThanOrEqual(4000);
        expect(result.markdown.endsWith("notes.")).toBe(true);
      })
  );
});

describe("extract-article op", () => {
  it.live("reads the saved copy from storage and writes nothing", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      const html = page(
        `<article><h1>Stored</h1><p>${sentences(20)}</p><p>${sentences(20, 30)}</p></article>`
      );
      bucket.objects.set(ARCHIVE_KEY, {
        bytes: new TextEncoder().encode(html),
      } as never);
      const env = { BUCKET: bucket as unknown as R2Bucket, ...linkFetcher() };
      const result = yield* extractArticleFromArchive(
        env,
        yield* parseExtractArticleParams({
          archiveKey: ARCHIVE_KEY,
          pageUrl: PAGE_URL,
        })
      );
      expect(result.kind).toBe("article");
      expect(bucket.puts).toEqual([]);
      expect(
        yield* extractArticleFromArchive(env, {
          archiveKey: "users/u1/cards/c1/page-archive/gone-archive.html",
          pageUrl: PAGE_URL,
        })
      ).toEqual({ kind: "missing" });
    })
  );

  it.live(
    "refuses keys that aren't a saved copy, and pages that aren't http(s)",
    () =>
      Effect.gen(function* () {
        for (const params of [
          { archiveKey: "users/u1/cards/c1/file/x.html", pageUrl: PAGE_URL },
          { archiveKey: "../etc/passwd", pageUrl: PAGE_URL },
          { archiveKey: ARCHIVE_KEY, pageUrl: "javascript:alert(1)" },
          { archiveKey: ARCHIVE_KEY },
        ]) {
          yield* failed(parseExtractArticleParams(params));
        }
      })
  );
});
