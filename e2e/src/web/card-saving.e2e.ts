import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { hold, refuse } from "../helpers/answers";
import { gotoApp } from "../helpers/app";
import { pressWhileComposing } from "../helpers/page-hooks";
import type { Browser } from "../helpers/test";
import { openCard, editNote } from "./editor-library";
import { expect, test } from "./fixtures";

const NOTES = "[data-panel-field=notes]";
const shownCard = (browser: Browser) =>
  browser.url().then((url) => new URL(url).searchParams.get("card"));

test("an open card and its note save by themselves", ({ browser, library }) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("Saved as you type", {
        notes: "Old note",
      });
      const saved = () => library.client.cards.get(id);
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = openCard(browser);
      const notes = browser.locator(NOTES);
      yield* Effect.promise(() => notes.fill("New note"));
      yield* Effect.promise(() =>
        expect.poll(() => saved().then((card) => card.notes)).toBe("New note")
      );
      yield* Effect.promise(() =>
        expect(
          dialog.getByRole("status").filter({ hasText: "Saved" })
        ).toBeVisible()
      );
      // Still being written in: nothing had to be left or closed.
      yield* Effect.promise(() => expect(notes).toBeFocused());

      const content = dialog.getByRole("textbox", "Markdown content");
      yield* editNote(browser, dialog);
      yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+a"));
      yield* Effect.promise(() => browser.keyboard.type("Saved by hand"));
      yield* Effect.promise(() =>
        browser.keyboard.press("ControlOrMeta+Enter")
      );
      yield* Effect.promise(() => expect(content).toHaveText("Saved by hand"));
      yield* Effect.promise(() =>
        expect
          .poll(() => saved().then((card) => card.content))
          .toBe("Saved by hand")
      );
    })
  ));

test("a refused edit stays: Done sends it again, Escape leaves on the second press, and the card has it when it opens again", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("Refused edits", { notes: "Old note" });
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = openCard(browser);
      const notes = browser.locator(NOTES);
      const failed = dialog
        .getByRole("status")
        .filter({ hasText: "Couldn't save" });
      const outage = yield* refuse(browser, "PATCH", `/v1/cards/${id}`, 400);
      const content = dialog.getByRole("textbox", "Markdown content");
      yield* editNote(browser, dialog);
      yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+a"));
      yield* Effect.promise(() => browser.keyboard.type("Sent twice"));
      yield* Effect.promise(() =>
        browser.keyboard.press("ControlOrMeta+Enter")
      );
      yield* Effect.promise(() => expect(failed).toBeVisible());
      yield* Effect.promise(() => expect(content).toHaveText("Sent twice"));
      yield* outage.works;
      yield* editNote(browser, dialog);
      yield* Effect.promise(() =>
        browser.keyboard.press("ControlOrMeta+Enter")
      );
      yield* Effect.promise(() => expect(failed).toHaveCount(0));
      yield* Effect.promise(() =>
        expect
          .poll(() => library.client.cards.get(id).then((card) => card.content))
          .toBe("Sent twice")
      );

      const again = yield* refuse(browser, "PATCH", `/v1/cards/${id}`, 400);
      yield* Effect.promise(() => notes.fill("Never saved"));
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(failed).toBeVisible());
      expect(again.sent.length).toBeGreaterThan(0);
      yield* Effect.promise(() => expect(notes).toHaveValue("Never saved"));
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(dialog).toBeHidden());

      // What was refused is back with the card, and saves once it can.
      yield* again.works;
      yield* Effect.promise(() =>
        screen.getByRole("button", "Text: Sent twice").click()
      );
      yield* Effect.promise(() => expect(notes).toHaveValue("Never saved"));
      yield* Effect.promise(() =>
        expect
          .poll(() => library.client.cards.get(id).then((card) => card.notes))
          .toBe("Never saved")
      );
    })
  ));

test("arrows pressed while a card is saved again add up and go once it has, or not at all", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const [, third, , first] = yield* Effect.forEach(
        ["Step four", "Step three", "Step two", "Step one"],
        (content) => library.create(content, { notes: "A note" })
      );
      yield* gotoApp(browser, `/?card=${first}`);
      const dialog = screen.getByRole("dialog");
      const notes = browser.locator(NOTES);
      const failed = dialog
        .getByRole("status")
        .filter({ hasText: "Couldn't save" });
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));
      const refusedEdit = Effect.fnUntraced(function* (text: string) {
        const outage = yield* refuse(browser, "PATCH", "/v1/cards/*", 400);
        yield* Effect.promise(() => notes.fill(text));
        yield* Effect.promise(() => dialog.focus());
        yield* Effect.promise(() => expect(failed).toBeVisible());
        return outage;
      });
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Next card")).toBeEnabled()
      );
      const outage = yield* refusedEdit("Edited");
      yield* outage.works;
      const slow = yield* hold(browser, "PATCH", "/v1/cards/*");
      for (const key of [
        "ArrowRight",
        "ArrowRight",
        "ArrowRight",
        "ArrowLeft",
      ]) {
        yield* press(key);
      }
      yield* Effect.promise(() =>
        expect.poll(() => slow.waiting.length).toBe(1)
      );
      expect(yield* Effect.promise(() => shownCard(browser))).toBe(first);
      slow.send();
      yield* Effect.promise(() =>
        expect.poll(() => shownCard(browser)).toBe(third)
      );
      const saved = yield* Effect.promise(() =>
        library.client.cards.get(first ?? "")
      );
      expect(saved.notes).toBe("Edited");
      yield* Effect.promise(() =>
        browser.unroute({ method: "PATCH", url: "**/v1/cards/*" })
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("textbox", "Markdown content")).toHaveText(
          "Step three"
        )
      );

      const again = yield* refusedEdit("Refused");
      const before = again.sent.length;
      yield* press("ArrowRight");
      yield* Effect.promise(() =>
        expect.poll(() => again.sent.length).toBe(before + 1)
      );
      yield* Effect.promise(() => expect(failed).toBeVisible());
      expect(yield* Effect.promise(() => shownCard(browser))).toBe(third);
      yield* Effect.promise(() => expect(notes).toHaveValue("Refused"));
    })
  ));

test("a card's tags follow the keys, and what was typed for one doesn't reach the next", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const older = yield* library.create("Untagged neighbour");
      const id = yield* library.create("Tagged here", {
        tags: ["Design", "old"],
      });
      yield* library.waitForProcessing([id]);
      const tagsOf = () =>
        library.client.cards.get(id).then(({ tags }) => tags);
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = screen.getByRole("dialog");
      const field = dialog.getByRole("textbox", "Add a tag");
      const type = (text: string) =>
        Effect.promise(() => browser.keyboard.type(text));
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Remove tag old")).toBeVisible()
      );
      yield* press("t");
      yield* Effect.promise(() => expect(field).toBeFocused());

      // Sent one after another while the card still shows its old tags.
      const slow = yield* hold(browser, "PATCH", `/v1/cards/${id}`);
      yield* press("Backspace");
      yield* type("first");
      yield* pressWhileComposing(browser, "Enter");
      yield* Effect.promise(() => expect(field).toHaveValue("first"));
      yield* press("Enter");
      yield* type("second,");
      yield* Effect.promise(() => expect(field).toHaveValue(""));
      yield* Effect.promise(() =>
        expect
          .poll(() => {
            slow.send();
            return tagsOf();
          })
          .toEqual(["Design", "first", "second"])
      );
      yield* Effect.promise(() =>
        browser.unroute({ method: "PATCH", url: `**/v1/cards/${id}` })
      );

      yield* type("  FIRST ");
      yield* press("Enter");
      yield* Effect.promise(() =>
        expect(
          browser
            .locator('[data-slot="toast"]')
            .filter({ hasText: "Already tagged #first" })
        ).toBeVisible()
      );
      yield* Effect.promise(() => expect(field).toHaveValue(""));

      yield* Effect.promise(() => field.fill("a".repeat(65)));
      yield* press("Enter");
      yield* Effect.promise(() =>
        expect(dialog.getByRole("alert")).toHaveText(
          "Each tag must be at most 64 characters"
        )
      );
      yield* Effect.promise(() => expect(field).toHaveValue("a".repeat(65)));

      // One of Teak's own suggestions, made the card's.
      const keep = dialog.getByRole("button", /^Keep tag /).first();
      const label = yield* Effect.promise(() =>
        keep.getAttribute("aria-label")
      );
      const kept = label?.replace("Keep tag ", "") ?? "";
      yield* Effect.promise(() => keep.click());
      const all = ["Design", "first", "second", kept];
      yield* Effect.promise(() => expect.poll(tagsOf).toEqual(all));
      yield* Effect.promise(() =>
        expect(
          dialog.getByRole("button", `Keep tag ${kept}`, { exact: true })
        ).toHaveCount(0)
      );

      yield* Effect.promise(() => field.fill("half typed"));
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Next card").click()
      );
      yield* Effect.promise(() =>
        expect.poll(() => shownCard(browser)).toBe(older)
      );
      yield* Effect.promise(() => expect(field).toHaveValue(""));
      expect(yield* Effect.promise(tagsOf)).toEqual(all);
    })
  ));
