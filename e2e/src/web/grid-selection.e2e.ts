import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { pretend, refuse } from "../helpers/answers";
import { gotoApp } from "../helpers/app";
import type { Browser } from "../helpers/test";
import type { EditorLibrary } from "./editor-library";
import { expect, test } from "./fixtures";

/** Three cards only a search for `marker` shows, the newest first. */
const threeCards = Effect.fnUntraced(function* (
  library: EditorLibrary,
  marker: string,
  body = ""
) {
  const ids: string[] = [];
  for (const name of ["one", "two", "three"]) {
    ids.unshift(yield* library.create(`${marker} ${name}${body}`));
  }
  return ids;
});

const grid = (browser: Browser) => {
  const press = (key: string) =>
    Effect.promise(() => browser.keyboard.press(key));
  const tile = (id: string) => browser.locator(`[data-card-id="${id}"]`);
  const picks = (count: number) =>
    Effect.promise(() =>
      expect(
        browser.locator('[data-card-id][aria-pressed="true"]')
      ).toHaveCount(count)
    );
  return { picks, press, tile };
};

test("select all takes only what is shown, and cards that failed stay picked", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const ids = yield* threeCards(library, "pickall");
      const kept = yield* library.create("pickall but not this one");
      yield* library.create("Another card");
      const { picks, press, tile } = grid(browser);
      yield* gotoApp(browser, "/?q=pickall");
      yield* Effect.promise(() => tile(ids[0]).focus());
      // With none picked it is the browser's own select all.
      yield* press("ControlOrMeta+a");
      yield* picks(0);
      yield* press("x");
      yield* picks(1);
      yield* press("ControlOrMeta+a");
      yield* picks(4);
      yield* Effect.promise(() => tile(kept).click());
      yield* picks(3);

      // One card can't be changed: it stays picked, to try again.
      yield* pretend(browser, "POST", "/v1/cards/bulk", {
        json: {
          failedIds: [ids[1]],
          operation: "archive",
          results: [
            { cardId: ids[0], index: 0, status: "success" },
            {
              code: "INTERNAL_ERROR",
              error: "Fixture outage",
              index: 1,
              status: "error",
            },
            { cardId: ids[2], index: 2, status: "success" },
          ],
          summary: { failed: 1, succeeded: 2, total: 3 },
        },
      });
      yield* press("e");
      yield* Effect.promise(() =>
        expect(
          screen.getByText("1 card selected", { exact: false })
        ).toBeVisible()
      );
      yield* picks(1);
      yield* Effect.promise(() =>
        expect(tile(ids[1])).toHaveAttribute("aria-pressed", "true")
      );
      yield* Effect.promise(() =>
        browser.unroute({ method: "POST", url: "**/v1/cards/bulk" })
      );
      yield* press("e");
      yield* picks(0);
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            library.client.cards.get(ids[1]).then((card) => card.isArchived)
          )
          .toBe(true)
      );
    })
  ));

test("the bar for picked cards: its menu's keys, Escape and Deselect", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const ids = yield* threeCards(library, "pickbar");
      for (const id of ids.slice(0, 2)) {
        yield* Effect.promise(() => library.client.cards.setFavorite(id, true));
      }
      const { picks, press, tile } = grid(browser);
      yield* gotoApp(browser, "/?q=pickbar");
      yield* Effect.promise(() => tile(ids[0]).focus());
      yield* press("x");
      yield* Effect.promise(() => tile(ids[1]).click());
      yield* Effect.promise(() => tile(ids[2]).click());
      yield* picks(3);
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toBeHidden()
      );

      yield* Effect.promise(() => tile(ids[2]).secondaryTap());
      yield* Effect.promise(() =>
        screen.getByRole("menuitem", "Deselect", { exact: false }).click()
      );
      yield* picks(2);

      const more = screen.getByRole("button", "More actions");
      const menu = screen.getByRole("menu");
      yield* Effect.promise(() => more.click());
      yield* Effect.promise(() => expect(menu).toBeVisible());
      yield* press("Escape");
      yield* Effect.promise(() => expect(menu).toBeHidden());
      yield* Effect.promise(() => expect(more).toBeFocused());
      yield* picks(2);

      // Both are favorites, so F takes that off, once.
      yield* Effect.promise(() => more.click());
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("menuitem", "Unfavorite", { exact: false })
        ).toBeVisible()
      );
      yield* press("f");
      yield* Effect.promise(() => expect(menu).toBeHidden());
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            Promise.all(
              ids.map((id) =>
                library.client.cards
                  .get(id)
                  .then(({ isFavorited }) => isFavorited)
              )
            )
          )
          .toEqual([false, false, false])
      );
    })
  ));

test("an empty folder's Add cards picks from the library, and only adds", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const ids = yield* threeCards(library, "shelve");
      const folder = yield* Effect.promise(() =>
        library.client.folders.create({ name: "Shelf" })
      );
      const { picks, press, tile } = grid(browser);
      yield* gotoApp(browser, `/f/${folder.id}`);
      const start = Effect.promise(() =>
        screen.getByRole("button", "Add cards").click()
      );
      yield* start;
      const add = screen.getByRole("button", "Add to Shelf");
      yield* Effect.promise(() => expect(add).toBeDisabled());
      yield* Effect.promise(() => tile(ids[0]).click());
      yield* Effect.promise(() => tile(ids[0]).click());
      yield* Effect.promise(() => expect(add).toBeDisabled());
      yield* Effect.promise(() => tile(ids[1]).click());
      yield* picks(1);
      // The keys of a normal selection do nothing here.
      yield* press("e");
      yield* Effect.promise(() => expect(tile(ids[1])).toBeVisible());
      yield* Effect.promise(() => add.click());
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Added 1 card to Shelf", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      const read = yield* Effect.promise(() =>
        library.client.cards.get(ids[1])
      );
      expect(read.folderIds).toEqual([folder.id]);
      expect(read.isArchived).toBe(false);
    })
  ));

test("a note's boxes only pick it while picking, and open it in Trash", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const ids = yield* threeCards(library, "tickpick", "\n\n- [ ] Milk");
      const { picks, press, tile } = grid(browser);
      const box = (id: string) =>
        browser
          .locator(`[data-card-shell]:has([data-card-id="${id}"])`)
          .getByText("Milk");
      const edits = yield* pretend(browser, "PATCH", "/v1/cards/*", {
        json: {},
      });
      yield* gotoApp(browser, "/?q=tickpick");
      yield* Effect.promise(() => tile(ids[0]).focus());
      yield* press("x");
      yield* Effect.promise(() => box(ids[1]).click());
      yield* picks(2);
      yield* press("1");
      yield* picks(2);
      yield* press("Delete");
      yield* Effect.promise(() => expect(tile(ids[1])).toBeHidden());
      yield* gotoApp(browser, "/trash?q=tickpick");
      yield* Effect.promise(() => box(ids[1]).click());
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toBeVisible()
      );
      expect(edits).toEqual([]);
    })
  ));

test("Empty Trash asks first, says when it failed, and has nothing to ask twice", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const ids = yield* threeCards(library, "emptying");
      yield* Effect.promise(() =>
        library.client.cards.bulk(
          "delete",
          ids.map((cardId) => ({ cardId }))
        )
      );
      yield* gotoApp(browser, "/trash");
      const ask = screen
        .getByRole("main")
        .getByRole("button", "Empty Trash")
        .first();
      const dialog = screen.getByRole("alertdialog", "Empty Trash?");
      yield* Effect.promise(() => ask.click());
      yield* Effect.promise(() =>
        expect(dialog.getByText("3 cards", { exact: false })).toBeVisible()
      );
      yield* Effect.promise(() => dialog.getByRole("button", "Cancel").click());
      yield* Effect.promise(() => expect(dialog).toBeHidden());
      const outage = yield* refuse(browser, "DELETE", "/v1/trash", 400);
      const empty = Effect.gen(function* () {
        yield* Effect.promise(() => ask.click());
        yield* Effect.promise(() =>
          dialog.getByRole("button", "Empty Trash").click()
        );
      });
      yield* empty;
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Couldn’t empty Trash. Try again.")
        ).toBeVisible()
      );
      yield* outage.works;
      yield* empty;
      yield* Effect.promise(() =>
        expect(screen.getByText("Trash is empty.")).toBeVisible({
          timeout: 30_000,
        })
      );
      yield* Effect.promise(() => expect(ask).toBeDisabled());
      // The command palette still offers it, and says there is nothing to do.
      yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+k"));
      yield* Effect.promise(() =>
        screen
          .getByRole("combobox", "Search commands, folders and cards")
          .fill("Empty Trash")
      );
      yield* Effect.promise(() =>
        screen.getByRole("option", "Empty Trash").click()
      );
      yield* Effect.promise(() =>
        expect(
          browser
            .locator('[data-slot="toast"]')
            .filter({ hasText: "Trash is empty." })
        ).toBeVisible()
      );
      yield* Effect.promise(() => expect(dialog).toBeHidden());
    })
  ));
