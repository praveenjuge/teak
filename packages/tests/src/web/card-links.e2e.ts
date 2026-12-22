import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import type { Locator } from "../helpers/test";
import { DIALOG_EDITOR, getBlockEditor, goToEnd } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

const pill = (dialog: Locator, name: string) => dialog.getByRole("link", name);

test("[[ links a card: the pill follows a rename, opens the card, shows Missing card in Trash, and Linked from opens the note", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const stamp = Date.now();
      const title = `Garden plan ${stamp}`;
      const targetId = yield* library.create(
        `${title}\n\nTomatoes by the fence.`
      );
      const noteId = yield* library.create(generateTestContent("Linking note"));

      const note = yield* library.open(noteId);
      yield* getBlockEditor(note);
      yield* goToEnd(browser, DIALOG_EDITOR);
      yield* Effect.promise(() => browser.keyboard.type(` see [[${stamp}`));
      const menu = screen.getByRole("listbox", "Link a card");
      yield* Effect.promise(() =>
        expect(menu.getByRole("option", title)).toBeVisible({
          timeout: 15_000,
        })
      );
      yield* Effect.promise(() => browser.keyboard.press("Enter"));
      yield* Effect.promise(() => expect(pill(note, title)).toBeVisible());
      yield* Effect.promise(() =>
        expect
          .poll(() => runSpec(library.read(noteId)))
          .toContain(`[[${title}|teak:${targetId}]]`)
      );

      yield* Effect.promise(() =>
        library.client.cards.update(targetId, {
          content: `${title} renamed\n\nTomatoes by the fence.`,
        })
      );
      yield* Effect.promise(() =>
        expect(pill(note, `${title} renamed`)).toBeVisible()
      );

      yield* Effect.promise(() => pill(note, `${title} renamed`).click());
      const target = screen.getByRole("dialog");
      yield* Effect.promise(() =>
        expect(target.getByText("Tomatoes by the fence.")).toBeVisible()
      );
      const linkedFrom = target.getByRole("region", "Linked from");
      yield* Effect.promise(() =>
        expect(
          linkedFrom.getByRole("button", ` see ${title} renamed`, {
            exact: false,
          })
        ).toBeVisible()
      );

      yield* Effect.promise(() =>
        linkedFrom.getByRole("button", /Linking note/).click()
      );
      yield* Effect.promise(() =>
        expect(
          pill(screen.getByRole("dialog"), `${title} renamed`)
        ).toBeVisible()
      );

      yield* Effect.promise(() => library.client.cards.delete(targetId));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("dialog").getByText("Missing card")
        ).toBeVisible()
      );

      // The note opened again still knows, with nothing new to read.
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toBeHidden()
      );
      yield* Effect.promise(() =>
        browser.locator(`[data-card-id="${noteId}"]`).click()
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("dialog").getByText("Missing card")
        ).toBeVisible()
      );
    })
  ));

test("[[ with no matching card: Enter types a new line and closes the list", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const noteId = yield* library.create(
        generateTestContent("No match note")
      );
      const note = yield* library.open(noteId);
      yield* getBlockEditor(note);
      yield* goToEnd(browser, DIALOG_EDITOR);
      yield* Effect.promise(() => browser.keyboard.type(" [[zzqx-nomatch"));
      const menu = screen.getByRole("listbox", "Link a card");
      yield* Effect.promise(() =>
        expect(screen.getByText("No matching cards")).toBeVisible({
          timeout: 15_000,
        })
      );
      yield* Effect.promise(() => browser.keyboard.press("Enter"));
      yield* Effect.promise(() => expect(menu).toBeHidden());
      yield* Effect.promise(() => browser.keyboard.type("next line"));
      yield* Effect.promise(() =>
        expect
          .poll(() => runSpec(library.read(noteId)))
          .toMatch(/ \\?\[\\?\[zzqx-nomatch\n\nnext line$/)
      );
    })
  ));
