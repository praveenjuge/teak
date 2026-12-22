import { describe, expect, test } from "bun:test";
import { it } from "@teak/effect-test";
import { Effect } from "effect";
import type { Shown } from "@/__tests__/helpers/page";
import { renderHtml } from "@/__tests__/helpers/page";

const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
// Without the state it hydrates from, which holds the Markdown as text.
const renderMarkup = (node: Shown) =>
  renderHtml(node, transport.client).replace(
    / data-effect-state="[^"]*"/gu,
    ""
  );

const { makeReader } = await import("./views");
const Reader = makeReader();
const { articleReaderState } = await import("../articleReaderState");
const { requestFileTextPreview } = await import("../fileTextPreviewCache");

const TEXT_KEY = "users/u/cards/card_1/article-text/a.md";
const IMAGE_URL =
  "https://files.test/users/u/cards/card_1/article-image/b.webp?sig=1";

const MARKDOWN = [
  "# Gardens in spring",
  "",
  "Plant the [marigolds](https://example.com/marigolds) first.",
  "",
  '![A rose](teak-image:0 "The first rose")',
  "",
  "![](teak-image:99)",
  "",
  "<script>alert(1)</script>",
  "",
  '<iframe src="https://evil.example"></iframe>',
  "",
  "[click me](javascript:alert(2)) and ![x](javascript:alert(3))",
  "",
  "| Plant | Month |",
  "| --- | --- |",
  "| Rose | May |",
  "",
  "## Care",
  "",
  "Water weekly.",
].join("\n");

const seed = Effect.fnUntraced(function* (key: string, markdown: string) {
  yield* requestFileTextPreview({
    cacheKey: key,
    fetchImpl: (() =>
      Promise.resolve(new Response(markdown))) as unknown as typeof fetch,
    fileUrl: "https://files.test/article.md",
  });
});

const card = (fields: Record<string, unknown> = {}) =>
  ({
    aiTags: [],
    archive: {
      bytes: 1,
      capturedAt: Date.UTC(2026, 9, 19, 12),
      kind: "full",
    },
    article: {
      byline: "Ada Writer",
      extractedAt: 2,
      imageUrls: [IMAGE_URL],
      key: TEXT_KEY,
      lang: "en",
      readingMinutes: 8,
      textUrl: "https://files.test/article.md",
      title: "Gardens in spring",
      wordCount: 1800,
    },
    id: "card_1",
    content: "https://www.example.com/gardens",
    createdAt: Date.UTC(2026, 9, 19, 12),
    type: "link",
    updatedAt: 0,
    url: "https://www.example.com/gardens",
    ...fields,
  }) as never;

const render = (props: Record<string, unknown> = {}) =>
  renderMarkup(Reader({ card: card(), ...props }));

describe("ArticleReader", () => {
  it.live(
    "maps teak-image references to signed URLs, with captions, and drops unknown ones",
    () =>
      Effect.gen(function* () {
        yield* seed(TEXT_KEY, MARKDOWN);
        const html = render();

        expect(html).toContain(`src="${IMAGE_URL}"`);
        expect(html).toContain('alt="A rose"');
        expect(html).toContain(">The first rose<");
        expect(html).not.toContain("teak-image:");
        expect(html.match(/<img /gu)?.filter(Boolean).length).toBe(2);
      })
  );

  it.live("strips scripts, frames and javascript: links and images", () =>
    Effect.gen(function* () {
      yield* seed(TEXT_KEY, MARKDOWN);
      const html = render();

      expect(html).not.toContain("<script");
      expect(html).not.toContain("<iframe");
      expect(html).not.toContain("evil.example");
      expect(html).not.toContain("javascript:");
      expect(html).toContain("click me");
    })
  );

  it.live("opens every article link in a new tab", () =>
    Effect.gen(function* () {
      yield* seed(TEXT_KEY, MARKDOWN);
      const html = render();

      expect(html).toContain(
        '<a href="https://example.com/marigolds" rel="noopener noreferrer" target="_blank">marigolds</a>'
      );
    })
  );
});

describe("articleReaderState", () => {
  test.each([
    [{ article: { readingMinutes: 1, wordCount: 100 } }, "ready"],
    [{ processingStatus: { article: { status: "pending" } } }, "preparing"],
    [{ processingStatus: { article: { status: "in_progress" } } }, "preparing"],
    [{ processingStatus: { article: { status: "failed" } } }, "failed"],
    [{ article: null }, "none"],
    [{ processingStatus: { article: { status: "completed" } } }, "none"],
    [{}, "none"],
  ])("%o is %s", (fields, kind) => {
    expect(articleReaderState({ type: "link", ...fields } as never).kind).toBe(
      kind as never
    );
  });

  test("only links have a Read tab", () => {
    expect(
      articleReaderState({
        article: { readingMinutes: 1, wordCount: 100 },
        type: "document",
      } as never).kind
    ).toBe("none");
  });
});
