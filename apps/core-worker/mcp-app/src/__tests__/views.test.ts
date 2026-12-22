import { describe, expect, test } from "bun:test";
import { SUPPORTED_LOCALES } from "@teak/i18n";
import { Effect } from "effect";
import { HtmlServer } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { type AppMessages, resolveAppLocale } from "../i18n";
import { type CardView, viewFromToolResult } from "../model";
import { TeakView, TeakViewEvents } from "../views";
import { linkCard, noteCard, paletteCard } from "./fixtures";

const catalog = async (locale: string): Promise<AppMessages> => {
  const messages = (
    await import(`../../../../../packages/i18n/messages/${locale}.json`)
  ).default as AppMessages;
  return { cards: { types: messages.cards.types }, mcpApp: messages.mcpApp };
};

const propsFor = async (view: CardView, locale = "en") => ({
  locale: resolveAppLocale(locale),
  messages: await catalog(locale),
  view,
});

const render = async (view: CardView, locale = "en") => {
  const { html } = await Effect.runPromise(
    HtmlServer.renderToHtml(TeakView, await propsFor(view, locale), {
      static: true,
    })
  );
  return { html };
};

type Scene = Effect.Success<ReturnType<typeof HtmlScene.make<typeof TeakView>>>;

const inScene = async (view: CardView, steps: (scene: Scene) => void) => {
  const props = await propsFor(view);
  await Effect.runPromise(
    Effect.scoped(Effect.map(HtmlScene.make(TeakView, props), steps))
  );
};

const search = viewFromToolResult({
  input: { q: "fonts" },
  result: { structuredContent: { items: [linkCard, noteCard, paletteCard] } },
  toolName: "teak_v1_search_cards",
});

describe("TeakView", () => {
  test("lists search results with images, titles and favorites", async () => {
    const { html } = await render(search);
    expect(html).toContain("Results for “fonts”");
    expect(html).toContain("3 cards");
    expect(html).toContain(
      'src="https://files.teakvault.com/r2/k1.webp?exp=1&amp;sig=a"'
    );
    expect(html).toContain("Variable fonts, explained");
    expect(html).toContain("Launch checklist");
    expect(html).toContain('aria-label="Favorite"');
    expect(html).toContain("background-color:#1F2937");
  });

  test("shows a card with its summary, notes, tags and both links", async () => {
    const { html } = await render(
      viewFromToolResult({ result: { structuredContent: linkCard } })
    );
    expect(html).toContain("A field guide to variable fonts on the web.");
    expect(html).toContain("Read before the redesign");
    expect(html).toContain("#typography");
    expect(html).toContain("Open in Teak");
    expect(html).toContain("Visit source");
  });

  test.each(SUPPORTED_LOCALES.filter((locale) => locale !== "en"))(
    "renders every view in %s without English",
    async (locale) => {
      const english = await catalog("en");
      const own = await catalog(locale);
      const views: CardView[] = [
        search,
        { cards: [], kind: "list", query: null, source: "recent" },
        viewFromToolResult({ result: { structuredContent: linkCard } }),
        { kind: "error" },
        { kind: "loading" },
      ];
      for (const view of views) {
        const { html } = await render(view, locale);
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
      expect((await render(search, locale)).html).toContain(
        own.mcpApp.searchTitle.replace("{query}", "fonts")
      );
    }
  );
});

describe("pressing and failing", () => {
  const image = HtmlLocator.role("img", { name: "Variable fonts, explained" });

  const detail = viewFromToolResult({
    result: { structuredContent: linkCard },
  });

  test("a tile asks to open its card in Teak", () =>
    inScene(search, (scene) => {
      scene
        .click("Variable fonts, explained")
        .emitted(TeakViewEvents.Opened({ url: linkCard.appUrl }));
    }));

  test("a card opens in Teak or at its source", () =>
    inScene(detail, (scene) => {
      scene
        .click(HtmlLocator.role("button", { name: "Open in Teak" }))
        .emitted(TeakViewEvents.Opened({ url: linkCard.appUrl }))
        .click(HtmlLocator.role("button", { name: "Visit source" }))
        .emitted(TeakViewEvents.Opened({ url: linkCard.url }));
    }));

  test("an image that fails to load goes away", () =>
    inScene(detail, (scene) => {
      scene.expect(image).toExist();
      scene.fire(image, "error").expect(image).toBeAbsent();
    }));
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
  test("a note shows its text once, without Markdown marks", async () => {
    const { html } = await render(
      viewFromToolResult({
        result: { structuredContent: { items: [noteCard] } },
      })
    );
    expect(html).not.toContain("# Launch");
    expect(html.match(/Launch checklist/gu)).toHaveLength(1);
  });

  test("a note's detail titles it by its first line and shows the rest", async () => {
    const { html } = await render(
      viewFromToolResult({ result: { structuredContent: noteCard } })
    );
    expect(html).toContain("<h1>Launch checklist</h1>");
    expect(html).toContain("Ship the connector, then the plugin.");
    expect(html.match(/Launch checklist/gu)).toHaveLength(1);
  });
});
