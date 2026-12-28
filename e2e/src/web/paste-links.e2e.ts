import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp, newNote } from "../helpers/app";
import { describe } from "../helpers/test";
import { NOTE_EDITOR, pasteMarkdown } from "./editor-library";
import { expect, test } from "./fixtures";

describe("Pasting a list of links", () => {
  test("saves 12 pasted links as 12 link cards", ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/");
        const run = `run=${Date.now()}`;
        const urls = Array.from(
          { length: 12 },
          (_, index) => `https://example.com/paste/${index + 1}?${run}`
        );
        const pastedCards = () =>
          Effect.promise(() => library.client.cards.list({ limit: 100 })).pipe(
            Effect.map((value) =>
              value.items.filter((card) => card.url?.includes(run))
            )
          );

        yield* newNote({ browser, screen });
        yield* pasteMarkdown(
          browser,
          NOTE_EDITOR,
          urls.map((url) => `- ${url}`).join("\n")
        );
        const save = screen.getByRole("button", "Save 12 links", {
          exact: false,
        });
        yield* Effect.promise(() => expect(save).toBeEnabled());
        yield* Effect.promise(() => save.click());

        yield* Effect.promise(() =>
          expect(screen.getByText("Saved 12 links")).toBeVisible({
            timeout: 60_000,
          })
        );
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  pastedCards().pipe(Effect.map((value) => value.length))
                ),
              { timeout: 60_000 }
            )
            .toBe(12)
        );
        const cards = yield* pastedCards();
        expect(cards.map((card) => card.url).sort()).toEqual([...urls].sort());
        expect(cards.every((card) => card.type === "link")).toBe(true);
        yield* Effect.promise(() =>
          expect(
            browser.locator(`main [data-card-id][aria-label*="${run}"]`)
          ).toHaveCount(12, { timeout: 60_000 })
        );
      })
    ));

  test("moves a pasted link already in Teak to the top instead of saving it twice", ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/");
        const run = `run=${Date.now()}`;
        const known = `https://example.com/known?${run}`;
        const { cardId: existing } = yield* Effect.promise(() =>
          library.client.cards.create({
            content: known,
          })
        );
        const pastedCards = () =>
          Effect.promise(() => library.client.cards.list({ limit: 100 })).pipe(
            Effect.map((value) =>
              value.items.filter((card) => card.url?.includes(run))
            )
          );

        yield* newNote({ browser, screen });
        yield* pasteMarkdown(
          browser,
          NOTE_EDITOR,
          [
            `https://example.com/new/1?${run}`,
            `https://www.example.com/known?${run}&utm_source=newsletter`,
            `https://example.com/new/2?${run}`,
          ].join("\n")
        );
        yield* Effect.promise(() =>
          screen.getByRole("button", "Save 3 links", { exact: false }).click()
        );

        yield* Effect.promise(() =>
          expect(
            screen.getByText(
              "Saved 2 links · 1 already in Teak, moved to the top"
            )
          ).toBeVisible({ timeout: 60_000 })
        );
        yield* Effect.promise(() =>
          expect
            .poll(
              () =>
                runSpec(
                  pastedCards().pipe(Effect.map((value) => value.length))
                ),
              { timeout: 60_000 }
            )
            .toBe(3)
        );
        const cards = yield* pastedCards();
        expect(cards.filter((card) => card.url?.includes("/known"))).toEqual([
          expect.objectContaining({ id: existing, url: known }),
        ]);
      })
    ));
});
