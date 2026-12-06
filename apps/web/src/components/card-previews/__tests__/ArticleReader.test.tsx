import { describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The real hooks, over a fake app API.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();
const renderMarkup = (node: ReactNode) =>
  renderToStaticMarkup(<transport.Provider>{node}</transport.Provider>);

const { ArticleReader, articleReaderState } = await import("../ArticleReader");
const { requestFileTextPreview } = await import("../fileTextPreviewCache");

const TEXT_KEY = "users/u/cards/card_1/article-text/a.md";
const IMAGE_KEY = "users/u/cards/card_1/article-image/b.webp";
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

const seed = async (key: string, markdown: string) => {
  await requestFileTextPreview({
    cacheKey: key,
    fetchImpl: (() =>
      Promise.resolve(new Response(markdown))) as unknown as typeof fetch,
    fileUrl: "https://files.test/article.md",
  });
};

const card = (fields: Record<string, unknown> = {}) =>
  ({
    _creationTime: 0,
    _id: "card_1",
    article: {
      byline: "Ada Writer",
      extractedAt: 2,
      imageKeys: [IMAGE_KEY],
      lang: "en",
      readingMinutes: 8,
      status: "ready",
      textKey: TEXT_KEY,
      title: "Gardens in spring",
      wordCount: 1800,
    },
    articleImageUrls: [IMAGE_URL],
    articleUrl: "https://files.test/article.md",
    content: "https://www.example.com/gardens",
    createdAt: Date.UTC(2026, 9, 19, 12),
    pageArchive: {
      bytes: 1,
      capturedAt: Date.UTC(2026, 9, 19, 12),
      kind: "full",
      source: "server",
      sourceUrl: "https://www.example.com/gardens",
      storageKey: "users/u/cards/card_1/page-archive/r1-archive.html",
    },
    type: "link",
    updatedAt: 0,
    url: "https://www.example.com/gardens",
    userId: "u",
    ...fields,
  }) as never;

const render = (props: Record<string, unknown> = {}) =>
  renderMarkup(<ArticleReader card={card()} {...props} />);

describe("ArticleReader", () => {
  test("maps teak-image references to signed URLs, with captions, and drops unknown ones", async () => {
    await seed(TEXT_KEY, MARKDOWN);
    const html = render();

    expect(html).toContain(`src="${IMAGE_URL}"`);
    expect(html).toContain('alt="A rose"');
    expect(html).toContain(">The first rose<");
    expect(html).not.toContain("teak-image:");
    expect(html.match(/<img /gu)?.filter(Boolean).length).toBe(2);
  });

  test("strips scripts, frames and javascript: links and images", async () => {
    await seed(TEXT_KEY, MARKDOWN);
    const html = render();

    expect(html).not.toContain("<script");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("evil.example");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("click me");
  });

  test("opens every article link in a new tab", async () => {
    await seed(TEXT_KEY, MARKDOWN);
    const html = render();

    expect(html).toContain(
      '<a href="https://example.com/marigolds" rel="noopener noreferrer" target="_blank">marigolds</a>'
    );
  });
});

describe("articleReaderState", () => {
  test.each([
    [{ article: { status: "ready" } }, "ready"],
    [{ processingStatus: { article: { status: "pending" } } }, "preparing"],
    [{ processingStatus: { article: { status: "in_progress" } } }, "preparing"],
    [{ processingStatus: { article: { status: "failed" } } }, "failed"],
    [{ article: { status: "none" } }, "none"],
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
        article: { status: "ready" },
        type: "document",
      } as never).kind
    ).toBe("none");
  });
});
