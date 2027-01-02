import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { gotoApp } from "../helpers/app";
import { expect, generateTestContent, test } from "./fixtures";

test("a card opens beside the library, which stays usable", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const older = generateTestContent("Older panel card");
      const newer = generateTestContent("Newer panel card");
      const olderId = yield* library.create(older);
      const newerId = yield* library.create(newer);
      const tile = (id: string) => browser.locator(`[data-card-id="${id}"]`);
      const panel = screen.getByRole("dialog");
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));
      const shows = Effect.fnUntraced(function* (id: string, text: string) {
        yield* Effect.promise(() =>
          expect(panel.getByRole("textbox", "Markdown content")).toContainText(
            text
          )
        );
        yield* Effect.promise(() =>
          expect(tile(id)).toHaveAttribute("aria-current", "true")
        );
      });

      const header = browser.locator("[data-page-header]");
      const search = screen.getByRole("combobox");

      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => expect(tile(newerId)).toBeVisible());
      const headerBox = yield* Effect.promise(() => header.boundingBox());
      const searchBox = yield* Effect.promise(() => search.boundingBox());
      yield* Effect.promise(() => tile(newerId).click());
      yield* shows(newerId, newer);
      yield* Effect.promise(() => expect(panel).toBeFocused());

      // The header keeps its place over the panel, which starts under it.
      expect(yield* Effect.promise(() => header.boundingBox())).toEqual(
        headerBox
      );
      expect(yield* Effect.promise(() => search.boundingBox())).toEqual(
        searchBox
      );
      const panelBox = yield* Effect.promise(() => panel.boundingBox());
      expect(panelBox?.y).toBe(headerBox?.height ?? 0);

      // Another tile, or an arrow key, swaps the card in the panel.
      yield* Effect.promise(() => tile(olderId).click());
      yield* shows(olderId, older);
      yield* press("ArrowLeft");
      yield* shows(newerId, newer);

      // The library's search works with a card open.
      yield* Effect.promise(() => search.click());
      yield* Effect.promise(() => search.pressSequentially("Older"));
      yield* Effect.promise(() => expect(search).toHaveValue("Older"));
      yield* Effect.promise(() => expect(panel).toBeVisible());
      yield* Effect.promise(() => search.fill(""));

      yield* Effect.promise(() => tile(olderId).click());
      yield* shows(olderId, older);
      yield* press("Escape");
      yield* Effect.promise(() => expect(panel).toBeHidden());
      yield* Effect.promise(() => expect(tile(olderId)).toBeFocused());
    })
  ));
