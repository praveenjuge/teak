import { afterEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { it } from "@teak/effect-test";
import { normalizeReaderText } from "@teak/shared/highlights/anchor";
import { markdownToReaderText } from "@teak/shared/highlights/readerText";
import { Effect } from "effect";
import type { Page } from "@/__tests__/helpers/page";
import type { NewHighlight } from "@/lib/cardHighlights";

// The reader's text cache reads a Response's stream, which needs Bun's own
// streams: every article is put in it before happy-dom replaces them.
const { requestFileTextPreview } = await import("../fileTextPreviewCache");
const seed = Effect.fnUntraced(function* (key: string, markdown: string) {
  yield* requestFileTextPreview({
    cacheKey: key,
    fetchImpl: (() =>
      Promise.resolve(new Response(markdown))) as unknown as typeof fetch,
    fileUrl: "https://files.test/article.md",
  });
});
const keyOf = (name: string) =>
  `users/u/cards/card_1/article-text/r1-${name.replace(/\W/gu, "")}.md`;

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

const card = (textKey: string, textUrl = "https://files.test/article.md") =>
  ({
    aiTags: [],
    article: {
      extractedAt: 2,
      imageUrls: [IMAGE_URL],
      key: textKey,
      readingMinutes: 3,
      textUrl,
      title: "Gardens in spring",
      wordCount: 600,
    },
    id: "card_1",
    content: "https://example.com/gardens",
    createdAt: 1,
    type: "link",
    updatedAt: 1,
    url: "https://example.com/gardens",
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
  await Effect.runPromise(seed(keyOf(name), markdown));
}
await Effect.runPromise(seed(keyOf("select"), SELECT_MARKDOWN));

if (!GlobalRegistrator.isRegistered) {
  GlobalRegistrator.register({ url: "http://localhost:3000" });
}

const { act, openPage, renderHtml } = await import("@/__tests__/helpers/page");
const { makeReader } = await import("./views");
const PlainReader = makeReader();
const { ARTICLE_BODY_ATTRIBUTE } = await import("../readerMarks");

describe("the server's reader text", () => {
  test.each(Object.entries(FIXTURES))(
    "is the reader's own text for %s",
    (name, markdown) => {
      const key = keyOf(name);
      const host = document.createElement("div");
      host.append(
        document
          .createRange()
          .createContextualFragment(
            renderHtml(PlainReader({ card: card(key) }), transport.client)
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
  let root: Page | undefined;
  afterEach(() =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* act(() => root?.close());
        root = undefined;
        document.body.innerHTML = "";
      })
    )
  );

  const mount = Effect.fnUntraced(function* () {
    const create = mock(
      (_cardId: string, _passage: NewHighlight) => Effect.void
    );
    const Reader = makeReader({ create });
    const busy: boolean[] = [];
    const key = keyOf("select");
    const host = document.createElement("div");
    document.body.append(host);
    root = openPage(host, transport.client);
    let seq = 0;
    const render = (kind?: "dismiss" | "highlight") =>
      act(() => {
        if (kind) {
          seq += 1;
        }
        root?.show(
          Reader({
            card: card(key),
            highlights: [],
            onEmit: (event) => {
              if (event._tag === "ReaderBusy") {
                busy.push(event.busy);
              }
            },
            request: kind ? { kind, seq } : null,
          })
        );
      });
    yield* render();
    const body = host.querySelector(
      `[${ARTICLE_BODY_ATTRIBUTE}]`
    ) as HTMLElement;
    return { ask: render, body, busy, create, host };
  });

  it.live(
    "pressing Highlight preserves the selected range until the click creates the highlight",
    () =>
      Effect.gen(function* () {
        const { body, host, create } = yield* mount();
        const range = document.createRange();
        range.selectNodeContents(body.querySelector("strong") as HTMLElement);
        yield* act(() =>
          Effect.gen(function* () {
            window.getSelection()?.removeAllRanges();
            window.getSelection()?.addRange(range);
            document.dispatchEvent(new Event("selectionchange"));
            yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
          })
        );
        const highlight = host.querySelector<HTMLButtonElement>(
          'button[aria-keyshortcuts="H"]'
        );
        const down = new MouseEvent("mousedown", {
          bubbles: true,
          cancelable: true,
        });
        highlight?.dispatchEvent(down);
        expect(down.defaultPrevented).toBe(true);
        yield* act(() => highlight?.click());
        expect(create).toHaveBeenCalledWith(
          "card_1",
          expect.objectContaining({ quote: "marigolds" })
        );
        expect(window.getSelection()?.isCollapsed).toBe(true);
      })
  );

  const selectBold = (body: HTMLElement) =>
    act(() =>
      Effect.gen(function* () {
        const range = document.createRange();
        range.selectNodeContents(body.querySelector("strong") as HTMLElement);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
      })
    );

  it.live("the modal's keys highlight a selection, or put it away first", () =>
    Effect.gen(function* () {
      const { ask, body, busy, host, create } = yield* mount();
      const button = () => host.querySelector('button[aria-keyshortcuts="H"]');
      expect(busy).not.toContain(true);

      yield* selectBold(body);
      expect(button()).not.toBeNull();
      expect(busy.at(-1)).toBe(true);
      yield* ask("dismiss");
      expect(busy.at(-1)).toBe(false);
      expect(button()).toBeNull();
      expect(create).not.toHaveBeenCalled();

      yield* selectBold(body);
      yield* ask("highlight");
      expect(create).toHaveBeenCalledTimes(1);
      expect(button()).toBeNull();
    })
  );

  it.live(
    "offsets of a selection across bold text map to its plain-text range",
    () =>
      Effect.gen(function* () {
        const { body } = yield* mount();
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
      })
  );

  it.live(
    "a selection that starts or ends inside a word takes in the whole word",
    () =>
      Effect.gen(function* () {
        const { body } = yield* mount();
        const index = indexBodyText(body);
        const paragraph = body.querySelector("p") as HTMLElement;
        const range = document.createRange();
        const bold = paragraph.querySelector("strong")?.firstChild as Text;
        range.setStart(bold, "mari".length);
        range.setEnd(paragraph.lastChild as Text, " fi".length);
        const span = spanOfRange(index, range);
        expect(span?.quote).toBe("marigolds first");
      })
  );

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
  let root: Page | undefined;
  afterEach(() =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* act(() => root?.close());
        root = undefined;
        document.body.innerHTML = "";
        Reflect.deleteProperty(document, "caretRangeFromPoint");
      })
    )
  );

  const openPendingNote = Effect.fnUntraced(function* (pointerType = "mouse") {
    const remove = mock((_row: unknown) => Effect.void);
    const host = document.createElement("div");
    document.body.append(host);
    root = openPage(host, transport.client);
    const updateNote = mock(
      (_highlight: unknown, _note: string) => Effect.void
    );
    const Reader = makeReader({ remove, updateNote });
    const render = Effect.fnUntraced(function* (
      highlights: never[],
      textUrl = "https://files.test/article.md"
    ) {
      yield* act(() =>
        Effect.gen(function* () {
          root?.show(
            Reader({ card: card(keyOf("select"), textUrl), highlights })
          );
          yield* Effect.sleep(30);
        })
      );
    });
    yield* render([]);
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
    yield* render([row(`optimistic-${start}-${end}`)]);
    yield* act(() =>
      Effect.gen(function* () {
        body.dispatchEvent(new PointerEvent("pointerup", { pointerType }));
        yield* Effect.sleep(30);
      })
    );
    const field = () =>
      document.querySelector("textarea") as HTMLTextAreaElement;
    return { field, render, row, updateNote, remove };
  });

  const type = (field: HTMLTextAreaElement, text: string) =>
    act(() => {
      const set = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(field),
        "value"
      )?.set;
      set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it.live(
    "touch opens a sheet with the selected quote and saves when closed",
    () =>
      Effect.gen(function* () {
        const { field, updateNote } = yield* openPendingNote("touch");
        const sheet = field().closest('[data-slot="sheet-content"]');
        expect(
          sheet?.querySelector('[data-slot="sheet-description"]')?.textContent
        ).toBe("them");
        yield* type(field(), "touch note");
        yield* act(() =>
          Effect.gen(function* () {
            sheet
              ?.querySelector<HTMLButtonElement>('[data-slot="sheet-close"]')
              ?.click();
            yield* Effect.promise(() => window.happyDOM.waitUntilComplete());
          })
        );
        expect(field()).toBeNull();
        expect(updateNote.mock.calls.at(-1)?.[1]).toBe("touch note");
      })
  );

  it.live(
    "desktop saves on modified Enter outside composition and removes the current highlight",
    () =>
      Effect.gen(function* () {
        const { field, updateNote, remove, render, row } =
          yield* openPendingNote();
        yield* render([row("h9")]);
        yield* type(field(), "desktop note");
        const press = (isComposing: boolean) =>
          field().dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              ctrlKey: true,
              isComposing,
              bubbles: true,
              cancelable: true,
            })
          );
        expect(press(true)).toBe(true);
        expect(updateNote).toHaveBeenCalledTimes(0);
        expect(press(false)).toBe(false);
        expect(updateNote.mock.calls.at(-1)?.[1]).toBe("desktop note");
        const popup = field().closest('[data-slot="popover-content"]');
        yield* act(() => popup?.querySelector("button")?.click());
        expect(remove.mock.calls.at(-1)?.[0]).toMatchObject({ id: "h9" });
        expect(field()).toBeNull();
      })
  );

  it.live(
    "keeps a draft typed before the server's row arrives, and saves it to that row",
    () =>
      Effect.gen(function* () {
        const { field, render, row, updateNote } = yield* openPendingNote();
        yield* type(field(), "my note");
        yield* render([row("h9")]);
        expect(field().value).toBe("my note");
        yield* act(() => {
          field().blur();
        });
        expect(updateNote.mock.calls.at(-1)?.[0]).toMatchObject({ id: "h9" });
        expect(updateNote.mock.calls.at(-1)?.[1]).toBe("my note");
      })
  );

  it.live("keeps a draft when the same article gets a fresh signed URL", () =>
    Effect.gen(function* () {
      const { field, render, row } = yield* openPendingNote();
      yield* render([row("h9")]);
      yield* type(field(), "my note");
      yield* render([row("h9")], "https://files.test/article.md?sig=2");
      expect(field().value).toBe("my note");
    })
  );

  it.live("saves a note still being typed when the reader closes", () =>
    Effect.gen(function* () {
      const { field, updateNote } = yield* openPendingNote();
      yield* type(field(), "half a thought");
      yield* act(() => root?.close());
      root = undefined;
      expect(updateNote.mock.calls.at(-1)?.[1]).toBe("half a thought");
    })
  );

  it.live(
    "shows the note of the row it merged into when the reader typed nothing",
    () =>
      Effect.gen(function* () {
        const { field, render, row, updateNote } = yield* openPendingNote();
        expect(field().value).toBe("");
        yield* render([row("h9", "kept note")]);
        expect(field().value).toBe("kept note");
        yield* act(() => {
          field().blur();
        });
        expect(updateNote.mock.calls.at(-1)?.[0]).toMatchObject({ id: "h9" });
        expect(updateNote.mock.calls.at(-1)?.[1]).toBe("kept note");
      })
  );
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
