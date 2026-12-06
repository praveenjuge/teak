import { afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { normalizeReaderText } from "@teak/shared/highlights/anchor";
import { markdownToReaderText } from "@teak/shared/highlights/readerText";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

// The reader's text cache reads a Response's stream, which needs Bun's own
// streams: every article is put in it before happy-dom replaces them.
const { requestFileTextPreview } = await import("../fileTextPreviewCache");
const seed = async (key: string, markdown: string) => {
  await requestFileTextPreview({
    cacheKey: key,
    fetchImpl: (() =>
      Promise.resolve(new Response(markdown))) as unknown as typeof fetch,
    fileUrl: "https://files.test/article.md",
  });
};
const keyOf = (name: string) =>
  `users/u/cards/card_1/article-text/r1-${name.replace(/\W/gu, "")}.md`;

// The real hooks, over a fake app API.
const { createAppTransport } = await import("@/__tests__/helpers/appTransport");
const transport = await createAppTransport();

const {
  indexBodyText,
  placeHighlights,
  rangeOfSpan,
  snapSpanToWords,
  spanOfRange,
} = await import("../highlightDom");

const IMAGE_URL = "https://files.test/rose.webp?sig=1";

const card = (textKey: string, fields: Record<string, unknown> = {}) =>
  ({
    _creationTime: 0,
    _id: "card_1",
    article: {
      extractedAt: 2,
      imageKeys: ["users/u/cards/card_1/article-image/r1-b.webp"],
      readingMinutes: 3,
      status: "ready",
      textKey,
      title: "Gardens in spring",
      wordCount: 600,
    },
    articleImageUrls: [IMAGE_URL],
    articleUrl: "https://files.test/article.md",
    content: "https://example.com/gardens",
    createdAt: 1,
    type: "link",
    updatedAt: 1,
    url: "https://example.com/gardens",
    userId: "u",
    ...fields,
  }) as never;

const FIXTURES: Record<string, string> = {
  "headings, lists, a quote and a table": [
    "# Gardens in spring",
    "",
    "Plant the **marigolds** _first_, then [water](https://example.com).",
    "",
    "- One",
    "- Two with `code`",
    "  - Nested",
    "",
    "1. First",
    "2. Second",
    "",
    "> A quote",
    "> on two lines",
    "",
    "| Plant | Month |",
    "| --- | ---: |",
    "| Rose | May |",
    "",
    "## Care",
    "",
    "Water weekly.  ",
    "Hard break above.",
  ].join("\n"),
  "images, captions, code and raw HTML": [
    'Before ![A rose](teak-image:0 "The first rose") after.',
    "",
    "![gone](teak-image:9)",
    "",
    "```js",
    "const x = 1;",
    "",
    "  return x;",
    "```",
    "",
    "<div>raw <b>html</b></div>",
    "",
    "Text with <span>inline</span> tags.",
  ].join("\n"),
  "footnotes, tasks and strikethrough": [
    "A claim[^1] and ~~an old one~~.",
    "",
    "- [x] Done",
    "- [ ] Not yet",
    "",
    "[^1]: The source.",
  ].join("\n"),
  "character references and footnote labels in any case": [
    "A caf&eacute; serves &frac12; a pie &times; 2 &#169; &#x1F600; &#0; &nope; &amp;hearts;.",
    "",
    "A note[^Note] and one that isn't[^missing], then `&eacute; in code`.",
    "",
    "[^note]: Its definition, in lower case.",
  ].join("\n"),
  "footnote definitions indented or inside a quote": [
    "One[^a], two[^b].",
    "",
    "   [^a]: Indented three spaces.",
    "",
    "> A quote.",
    ">",
    "> [^b]: Defined inside the quote.",
  ].join("\n"),
  "right-to-left and Japanese": [
    "## الحديقة",
    "",
    "الحديقة جميلة في الربيع.",
    "",
    "庭の話。春にはマリーゴールドを植えます。",
  ].join("\n"),
};

const SELECT_MARKDOWN = [
  "# Gardens in spring",
  "",
  "Plant the **marigolds** first.",
  "",
  "Water them in the morning.",
].join("\n");

for (const [name, markdown] of Object.entries(FIXTURES)) {
  await seed(keyOf(name), markdown);
}
await seed(keyOf("select"), SELECT_MARKDOWN);

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { ARTICLE_BODY_ATTRIBUTE, ArticleReader } = await import(
  "../ArticleReader"
);

describe("the server's reader text", () => {
  test.each(Object.entries(FIXTURES))(
    "is the reader's own text for %s",
    (name, markdown) => {
      const key = keyOf(name);
      const host = document.createElement("div");
      host.append(
        document.createRange().createContextualFragment(
          renderToStaticMarkup(
            <transport.Provider>
              <ArticleReader card={card(key)} />
            </transport.Provider>
          )
        )
      );
      const body = host.querySelector(`[${ARTICLE_BODY_ATTRIBUTE}]`);
      expect(body).not.toBeNull();
      expect(normalizeReaderText(body?.textContent ?? "")).toBe(
        markdownToReaderText(markdown, {
          imageCount: 1,
          title: "Gardens in spring",
        })
      );
    }
  );
});

describe("selecting in the reader", () => {
  let root: Root | undefined;
  afterEach(async () => {
    await act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
  });

  const mount = async (create = mock(async () => true)) => {
    const key = keyOf("select");
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(() => {
      root?.render(
        <transport.Provider>
          <ArticleReader
            card={card(key)}
            highlights={{
              create,
              highlights: [],
              isFull: false,
              remove: mock(async () => undefined),
              updateNote: mock(async () => undefined),
            }}
          />
        </transport.Provider>
      );
    });
    const body = host.querySelector(
      `[${ARTICLE_BODY_ATTRIBUTE}]`
    ) as HTMLElement;
    return { body, create, host };
  };

  test("offsets of a selection across bold text map to its plain-text range", async () => {
    const { body } = await mount();
    const index = indexBodyText(body);
    const paragraph = body.querySelector("p") as HTMLElement;
    const range = document.createRange();
    range.setStart(paragraph.firstChild as Text, "Plant the ".length);
    range.setEnd(paragraph.lastChild as Text, " first".length);
    const span = spanOfRange(index, range);
    expect(span?.quote).toBe("marigolds first");
    expect(index.map.text.slice(span?.start, span?.end)).toBe(
      "marigolds first"
    );
    const back = span ? rangeOfSpan(index, span.start, span.end) : null;
    expect(back?.toString()).toBe("marigolds first");
  });

  test("a selection that starts or ends inside a word takes in the whole word", async () => {
    const { body } = await mount();
    const index = indexBodyText(body);
    const paragraph = body.querySelector("p") as HTMLElement;
    const range = document.createRange();
    const bold = paragraph.querySelector("strong")?.firstChild as Text;
    range.setStart(bold, "mari".length);
    range.setEnd(paragraph.lastChild as Text, " fi".length);
    const span = spanOfRange(index, range);
    expect(span?.quote).toBe("marigolds first");
  });

  test.each([
    ["Bauhaus (Germany) school", "Bauhaus (Germ", "Bauhaus (Germany"],
    ["Bauhaus (Germany) school", "haus (Germany)", "Bauhaus (Germany)"],
    ["the quick brown fox", " quick ", " quick "],
    ["don't stop", "on", "don't"],
    ["東京は日本の首都です", "東京", "東京"],
  ])("in %p, %p snaps to %p", (text, picked, expected) => {
    const start = text.indexOf(picked);
    const span = snapSpanToWords(text, start, start + picked.length);
    expect(text.slice(span.start, span.end)).toBe(expected);
  });
});

describe("a highlight's open note across the save", () => {
  let root: Root | undefined;
  afterEach(async () => {
    await act(() => root?.unmount());
    root = undefined;
    document.body.innerHTML = "";
    Reflect.deleteProperty(document, "caretRangeFromPoint");
  });

  const openPendingNote = async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const updateNote = mock((_highlight: unknown, _note: string) =>
      Promise.resolve()
    );
    const render = async (highlights: never[]) => {
      await act(async () => {
        root?.render(
          <transport.Provider>
            <ArticleReader
              card={card(keyOf("select"))}
              highlights={{
                create: mock(async () => true),
                highlights,
                isFull: false,
                remove: mock(async () => undefined),
                updateNote,
              }}
            />
          </transport.Provider>
        );
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
    };
    await render([]);
    const body = host.querySelector(
      `[${ARTICLE_BODY_ATTRIBUTE}]`
    ) as HTMLElement;
    const start = indexBodyText(body).map.text.indexOf("them");
    const end = start + "them".length;
    const row = (id: string, note?: string) =>
      ({
        anchored: true,
        articleKey: "article",
        cardId: "card_1",
        createdAt: 1,
        end,
        id,
        note: note ?? null,
        prefix: null,
        quote: "them",
        source: "reader",
        start,
        suffix: null,
        updatedAt: 1,
      }) as never;
    const word = (body.querySelectorAll("p")[1] as HTMLElement)
      .firstChild as Text;
    Object.assign(document, {
      caretRangeFromPoint: () => {
        const range = document.createRange();
        range.setStart(word, "Water th".length);
        range.collapse(true);
        return range;
      },
    });
    window.getSelection()?.removeAllRanges();
    await render([row(`optimistic-${start}-${end}`)]);
    await act(async () => {
      body.dispatchEvent(new Event("pointerup"));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const field = () =>
      document.querySelector("textarea") as HTMLTextAreaElement;
    return { field, render, row, updateNote };
  };

  const type = (field: HTMLTextAreaElement, text: string) =>
    act(() => {
      const set = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(field),
        "value"
      )?.set;
      set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });

  test("keeps a draft typed before the server's row arrives, and saves it to that row", async () => {
    const { field, render, row, updateNote } = await openPendingNote();
    await type(field(), "my note");
    await render([row("h9")]);
    expect(field().value).toBe("my note");
    await act(() => {
      field().blur();
    });
    expect(updateNote.mock.calls.at(-1)?.[0]).toMatchObject({ id: "h9" });
    expect(updateNote.mock.calls.at(-1)?.[1]).toBe("my note");
  });

  test("shows the note of the row it merged into when the reader typed nothing", async () => {
    const { field, render, row, updateNote } = await openPendingNote();
    expect(field().value).toBe("");
    await render([row("h9", "kept note")]);
    expect(field().value).toBe("kept note");
    await act(() => {
      field().blur();
    });
    expect(updateNote.mock.calls.at(-1)?.[0]).toMatchObject({ id: "h9" });
    expect(updateNote.mock.calls.at(-1)?.[1]).toBe("kept note");
  });
});

describe("placeHighlights", () => {
  test("finds a highlight again by its quote when its offsets went stale", () => {
    const placed = {
      anchored: true,
      end: null,
      prefix: null,
      start: null,
      suffix: null,
    };
    const text = "One two three. Four five six.";
    expect(
      placeHighlights(text, [
        { ...placed, id: "a", quote: "Four five", start: 0, end: 9 },
        { ...placed, id: "b", quote: "Gone", start: 0, end: 4 },
        { ...placed, anchored: false, id: "c", quote: "One" },
      ])
    ).toEqual([{ id: "a", start: 15, end: 24 }]);
  });
});
