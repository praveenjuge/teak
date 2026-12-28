import { test } from "bun:test";
import { SUPPORTED_LOCALES } from "@teak/shared/i18n";
import { describe, expect, it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { HtmlServer } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { type AppMessages, resolveAppLocale } from "../i18n";
import { type CardView, viewFromToolResult } from "../model";
import { TeakView, TeakViewEvents } from "../views";
import { linkCard, noteCard, paletteCard } from "./fixtures";

const catalog = Effect.fnUntraced(function* (locale: string) {
  const messages = (yield* Effect.promise(
    () => import(`../../../../../packages/shared/i18n/messages/${locale}.json`)
  )).default as AppMessages;
  return { cards: { types: messages.cards.types }, mcpApp: messages.mcpApp };
});

const propsFor = Effect.fnUntraced(function* (view: CardView, locale = "en") {
  return {
    locale: resolveAppLocale(locale),
    messages: yield* catalog(locale),
    view,
  };
});

const render = Effect.fnUntraced(function* (view: CardView, locale = "en") {
  return yield* HtmlServer.renderToHtml(
    TeakView,
    yield* propsFor(view, locale),
    { static: true }
  );
});

type Scene = Effect.Success<ReturnType<typeof HtmlScene.make<typeof TeakView>>>;

const inScene = Effect.fnUntraced(function* (
  view: CardView,
  steps: (scene: Scene) => void
) {
  steps(yield* HtmlScene.make(TeakView, yield* propsFor(view)));
});

const search = viewFromToolResult({
  input: { q: "fonts" },
  result: { structuredContent: { items: [linkCard, noteCard, paletteCard] } },
  toolName: "teak_v1_search_cards",
});

describe("TeakView", () => {
  it.live("lists search results with images, titles and favorites", () =>
    Effect.gen(function* () {
      const { html } = yield* render(search);
      expect(html).toContain("Results for “fonts”");
      expect(html).toContain("3 cards");
      expect(html).toContain(
        'src="https://files.teakvault.com/r2/k1.webp?exp=1&amp;sig=a"'
      );
      expect(html).toContain("Variable fonts, explained");
      expect(html).toContain("Launch checklist");
      expect(html).toContain('aria-label="Favorite"');
      expect(html).toContain("background-color:#1F2937");
    })
  );

  it.live("shows a card with its summary, notes, tags and both links", () =>
    Effect.gen(function* () {
      const { html } = yield* render(
        viewFromToolResult({ result: { structuredContent: linkCard } })
      );
      expect(html).toContain("A field guide to variable fonts on the web.");
      expect(html).toContain("Read before the redesign");
      expect(html).toContain("#typography");
      expect(html).toContain("Open in Teak");
      expect(html).toContain("Visit source");
    })
  );

  test.each(SUPPORTED_LOCALES.filter((locale) => locale !== "en"))(
    "renders every view in %s without English",
    (locale) =>
      runTest(
        Effect.gen(function* () {
          const english = yield* catalog("en");
          const own = yield* catalog(locale);
          const views: CardView[] = [
            search,
            { cards: [], kind: "list", query: null, source: "recent" },
            viewFromToolResult({ result: { structuredContent: linkCard } }),
            { kind: "error" },
            { kind: "loading" },
          ];
          for (const view of views) {
            const { html } = yield* render(view, locale);
            for (const key of [
              "openInTeak",
              "recentTitle",
              "loading",
              "error",
            ] as const) {
              if (own.mcpApp[key] !== english.mcpApp[key]) {
                expect(html).not.toContain(english.mcpApp[key]);
              }
            }
          }
          expect((yield* render(search, locale)).html).toContain(
            own.mcpApp.searchTitle.replace("{query}", "fonts")
          );
        })
      )
  );
});

describe("pressing and failing", () => {
  const image = HtmlLocator.role("img", { name: "Variable fonts, explained" });

  const detail = viewFromToolResult({
    result: { structuredContent: linkCard },
  });

  it.live("a tile asks to open its card in Teak", () =>
    inScene(search, (scene) => {
      scene
        .click("Variable fonts, explained")
        .emitted(TeakViewEvents.Opened({ url: linkCard.appUrl }));
    })
  );

  it.live("a card opens in Teak or at its source", () =>
    inScene(detail, (scene) => {
      scene
        .click(HtmlLocator.role("button", { name: "Open in Teak" }))
        .emitted(TeakViewEvents.Opened({ url: linkCard.appUrl }))
        .click(HtmlLocator.role("button", { name: "Visit source" }))
        .emitted(TeakViewEvents.Opened({ url: linkCard.url }));
    })
  );

  it.live("an image that fails to load goes away", () =>
    inScene(detail, (scene) => {
      scene.expect(image).toExist();
      scene.fire(image, "error").expect(image).toBeAbsent();
    })
  );
});

describe("resolveAppLocale", () => {
  test.each([
    ["en-US", "en"],
    ["pt-PT", "pt-BR"],
    ["zh-CN", "zh-Hans"],
    ["zh-Hant-TW", "en"],
    ["nl-NL", "en"],
    [undefined, "en"],
  ])("maps %s to %s", (hostLocale, locale) => {
    expect(resolveAppLocale(hostLocale)).toBe(locale as never);
  });
});

describe("text previews", () => {
  it.live("a note shows its text once, without Markdown marks", () =>
    Effect.gen(function* () {
      const { html } = yield* render(
        viewFromToolResult({
          result: { structuredContent: { items: [noteCard] } },
        })
      );
      expect(html).not.toContain("# Launch");
      expect(html.match(/Launch checklist/gu)).toHaveLength(1);
    })
  );

  it.live(
    "a note's detail titles it by its first line and shows the rest",
    () =>
      Effect.gen(function* () {
        const { html } = yield* render(
          viewFromToolResult({ result: { structuredContent: noteCard } })
        );
        expect(html).toContain("<h1>Launch checklist</h1>");
        expect(html).toContain("Ship the connector, then the plugin.");
        expect(html.match(/Launch checklist/gu)).toHaveLength(1);
      })
  );
});
