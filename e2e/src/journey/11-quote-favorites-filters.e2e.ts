import { Effect } from "effect";
import { effectTest, runSpec } from "../effect/suite";
import { clientFor, createAccount, gotoApp } from "../helpers/app";
import {
  clickReplacedNode,
  describe,
  expect,
  retry,
  type Screen,
} from "../helpers/test";

let apiKey = "";

const filtersContext = () => {
  expect(apiKey, "web-filters API key").toMatch(/^teakapi_/);
  return { api: clientFor(apiKey), apiKey };
};

const markerFor = (label: string) => `e2e-${label}-${Date.now().toString(36)}`;

const cardText = (screen: Screen, text: string | RegExp) =>
  screen.getByRole("main").getByText(text, { exact: false }).first();

const focusSearch = Effect.fnUntraced(function* (screen: Screen) {
  const search = screen.getByRole("combobox");
  yield* Effect.promise(() => search.click());
  return search;
});

const clearFilters = Effect.fnUntraced(function* (screen: Screen) {
  const clear = screen.getByRole("button", /Clear (All|filters)/i, {
    visible: true,
  });
  yield* retry(
    Effect.gen(function* () {
      if (yield* Effect.promise(() => clear.isVisible().catch(() => false))) {
        yield* Effect.promise(() => clear.click({ timeout: 2000 }));
      }
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("button", /^Remove type /, { visible: true })
        ).toHaveCount(0, { timeout: 2000 })
      );
    })
  );
});

describe("quote, favorites, and type filters", { serial: true }, () => {
  effectTest(
    "quote cards open in the modal and stay searchable",
    {
      timeout: 180_000,
    },
    ({ browser, screen }) =>
      Effect.gen(function* () {
        apiKey =
          (yield* createAccount({ browser, screen }, "web-filters")).apiKey ??
          "";
        const { api } = filtersContext();
        const marker = markerFor("quote");
        const quoteBody = `${marker} be curious always`;
        const created = yield* Effect.promise(() =>
          api.cards.create({
            content: `"${quoteBody}"`,
            tags: ["e2e", "quote"],
            source: "e2e",
          })
        );

        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.gen(function* () {
                    const card = yield* Effect.promise(() =>
                      api.cards.get(created.cardId)
                    );
                    return card.type;
                  })
                ),
              { timeout: 45_000, interval: 1000 }
            )
            .toBe("quote")
        );

        yield* gotoApp(browser, "/");
        yield* Effect.promise(() =>
          expect(cardText(screen, quoteBody)).toBeVisible({
            timeout: 30_000,
          })
        );
        yield* Effect.promise(() => cardText(screen, quoteBody).click());
        const dialog = screen.getByRole("dialog");
        yield* Effect.promise(() => expect(dialog).toBeVisible());
        yield* Effect.promise(() =>
          expect(dialog.getByText(/Quote/i).first()).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(browser.locator('[role="dialog"] main textarea')).toHaveValue(
            quoteBody
          )
        );
        yield* Effect.promise(() => browser.keyboard.press("Escape"));

        const search = yield* focusSearch(screen);
        yield* Effect.promise(() => search.fill(marker));
        yield* Effect.promise(() =>
          expect(cardText(screen, quoteBody)).toBeVisible()
        );
        yield* Effect.promise(() => search.fill(""));
      })
  );

  effectTest(
    "favorites filter and unfavorite stay coherent",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        const { api } = filtersContext();
        const marker = markerFor("fav");
        const favorited = yield* Effect.promise(() =>
          api.cards.create({
            content: `${marker} keep-me`,
            tags: ["e2e"],
            source: "e2e",
          })
        );
        yield* Effect.promise(() =>
          api.cards.create({
            content: `${marker} hide-me`,
            tags: ["e2e"],
            source: "e2e",
          })
        );
        yield* Effect.promise(() =>
          api.cards.setFavorite(favorited.cardId, true)
        );

        yield* gotoApp(browser, "/");
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} keep-me`)).toBeVisible({
            timeout: 30_000,
          })
        );
        yield* clickReplacedNode(screen.getByRole("link", "Favorites"));
        yield* Effect.promise(() =>
          expect(screen.getByPlaceholder("Search favorites")).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} keep-me`)).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} hide-me`)).not.toBeVisible()
        );

        yield* Effect.promise(() =>
          cardText(screen, `${marker} keep-me`).click()
        );
        yield* clickReplacedNode(
          screen
            .getByRole("dialog")
            .getByRole("button", "Unfavorite", { exact: false })
        );
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} keep-me`)).not.toBeVisible({
            timeout: 15_000,
          })
        );
        yield* clickReplacedNode(screen.getByRole("link", "Everything"));
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} keep-me`)).toBeVisible()
        );
      })
  );

  effectTest(
    "type filters for quote and palette isolate matching cards",
    ({ browser, screen }) =>
      Effect.gen(function* () {
        const { api } = filtersContext();
        const marker = markerFor("type");
        const quote = yield* Effect.promise(() =>
          api.cards.create({
            content: `"${marker} quoted line"`,
            tags: ["e2e"],
            source: "e2e",
          })
        );
        const palette = yield* Effect.promise(() =>
          api.cards.create({
            content: `#AABBCC #DDEEFF ${marker}`,
            tags: ["e2e"],
            source: "e2e",
          })
        );
        yield* Effect.promise(() =>
          api.cards.create({
            content: `${marker} plain note`,
            tags: ["e2e"],
            source: "e2e",
          })
        );

        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  Effect.gen(function* () {
                    const [quoteCard, paletteCard] = yield* Effect.all(
                      [
                        Effect.promise(() => api.cards.get(quote.cardId)),
                        Effect.promise(() => api.cards.get(palette.cardId)),
                      ],
                      { concurrency: "unbounded" }
                    );
                    return `${quoteCard?.type}:${paletteCard?.type}`;
                  })
                ),
              { timeout: 45_000, interval: 1000 }
            )
            .toBe("quote:palette")
        );

        yield* gotoApp(browser, "/");
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} plain note`)).toBeVisible({
            timeout: 30_000,
          })
        );

        const pickType = Effect.fnUntraced(function* (name: string) {
          const item = screen.getByRole("menuitemcheckbox", name);
          yield* retry(
            Effect.gen(function* () {
              if (
                !(yield* Effect.promise(() =>
                  item.isVisible().catch(() => false)
                ))
              ) {
                yield* clickReplacedNode(screen.getByRole("button", /^View/));
              }
              yield* Effect.promise(() => item.click({ timeout: 2000 }));
            })
          );
          yield* Effect.promise(() => browser.keyboard.press("Escape"));
        });
        yield* pickType("Quote");
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} quoted line`)).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} plain note`)).not.toBeVisible()
        );
        yield* clearFilters(screen);

        yield* pickType("Palette");
        yield* Effect.promise(() =>
          expect(
            browser.locator(`main [data-card-id="${palette.cardId}"]`).first()
          ).toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(cardText(screen, `${marker} plain note`)).not.toBeVisible()
        );
        yield* Effect.promise(() =>
          expect(screen.getByRole("main")).not.toContainText(
            `${marker} quoted line`
          )
        );
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("button", "Remove type Palette")
          ).toBeVisible()
        );
        yield* clearFilters(screen);
      })
  );
});
