import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { refuse } from "../helpers/answers";
import { gotoApp } from "../helpers/app";
import { pressWhileComposing } from "../helpers/page-hooks";
import { openCard, editNote } from "./editor-library";
import { expect, test } from "./fixtures";

test("the details name the kind and where it came from", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const older = yield* library.create("Kept from nowhere");
      const id = yield* library.create("Kept from a page", {
        sourceTitle: "An essay on keeping things",
        sourceUrl: "https://www.example.com/essay",
      });
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = screen.getByRole("dialog");
      const from = dialog.getByRole("link", "example.com");
      yield* Effect.promise(() =>
        expect(from).toHaveAttribute("href", "https://www.example.com/essay")
      );
      // A note's own text is enough until it has notes.
      yield* Effect.promise(() =>
        expect(browser.locator("[data-panel-field=notes]")).toHaveCount(0)
      );
      yield* Effect.promise(() =>
        dialog.getByRole("button", "Next card").click()
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            browser.url().then((url) => new URL(url).searchParams.get("card"))
          )
          .toBe(older)
      );
      yield* Effect.promise(() => expect(from).toHaveCount(0));

      yield* Effect.promise(() =>
        dialog.getByRole("button", "Text", { exact: true }).click()
      );
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            browser.url().then((url) => new URL(url).searchParams.get("type"))
          )
          .toBe("text")
      );
    })
  ));

test("a card in Trash can be read but not changed", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const note = yield* library.create("Thrown away note", {
        tags: ["design"],
      });
      const quote = yield* library.create("Be curious.", { cardType: "quote" });
      for (const id of [note, quote]) {
        yield* Effect.promise(() => library.client.cards.delete(id));
      }
      yield* gotoApp(browser, "/trash");
      const dialog = screen.getByRole("dialog");
      const open = (name: string) =>
        Effect.promise(() => screen.getByRole("button", name).click());
      yield* open("Text: Thrown away note");
      yield* Effect.promise(() =>
        expect(dialog.getByText("This card is in Trash")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByText("Thrown away note").first()).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "design")).toBeVisible()
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("textbox", "Add a tag")).toHaveCount(0)
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Remove tag design")).toHaveCount(0)
      );
      yield* Effect.promise(() =>
        expect(dialog.getByRole("button", "Edit")).toHaveCount(0)
      );
      yield* Effect.promise(() =>
        expect(
          browser.locator('[role="dialog"] [contenteditable="true"]')
        ).toHaveCount(0)
      );
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(dialog).toBeHidden());
      yield* open("Quote: Be curious.");
      yield* Effect.promise(() =>
        expect(dialog.getByRole("textbox", "Quote")).toHaveAttribute(
          "readonly",
          ""
        )
      );
    })
  ));

test("a link's title folds pasted lines, waits for IME, and a blank one brings back the last one", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const url = "https://example.com/titled";
      const id = yield* library.create(url, { cardType: "link", url });
      const titleOf = () =>
        library.client.cards.get(id).then((card) => card.metadataTitle);
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = screen.getByRole("dialog");
      const title = dialog.getByRole("textbox", "Title");
      yield* Effect.promise(() => expect(title).toHaveValue(url));
      yield* Effect.promise(() => title.fill("   "));
      yield* Effect.promise(() => dialog.focus());
      yield* Effect.promise(() => expect(title).toHaveValue(url));

      yield* Effect.promise(() => title.fill("One \n two"));
      yield* pressWhileComposing(browser, "Enter");
      yield* Effect.promise(() => expect(title).toBeFocused());
      yield* Effect.promise(() => title.press("Enter"));
      yield* Effect.promise(() => expect(dialog).toBeFocused());
      yield* Effect.promise(() => expect.poll(titleOf).toBe("One two"));
    })
  ));

test("a picture a link can't take says so, and can be picked again", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const url = "https://example.com/pictured";
      const id = yield* library.create(url, { cardType: "link", url });
      yield* gotoApp(browser, `/?card=${id}`);
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toBeVisible()
      );
      const toast = browser.locator('[data-slot="toast"]');
      const picture = browser.locator("[data-testid=link-image-input]");
      const replace = screen
        .getByRole("dialog")
        .getByRole("button", "Replace image");
      const lamp = {
        buffer: Buffer.from(
          yield* Effect.promise(() =>
            browser.evaluate(() => {
              const canvas = document.createElement("canvas");
              canvas.getContext("2d")?.fillRect(0, 0, 200, 100);
              return canvas.toDataURL("image/png").split(",")[1] ?? "";
            })
          ),
          "base64"
        ),
        mimeType: "image/png",
        name: "lamp.png",
      };
      const outage = yield* refuse(browser, "PUT", "/**", 400);
      for (const times of [1, 2]) {
        yield* Effect.promise(() => picture.setInputFiles(lamp));
        yield* Effect.promise(() =>
          expect.poll(() => outage.sent.length).toBe(times)
        );
        yield* Effect.promise(() => expect(toast.first()).toBeVisible());
        // Its button waits for the last try to end, which this input doesn't.
        yield* Effect.promise(() => expect(replace).toBeEnabled());
      }
      yield* outage.works;
      yield* Effect.promise(() => picture.setInputFiles(lamp));
      yield* Effect.promise(() =>
        expect(toast.filter({ hasText: "Image replaced" })).toBeVisible()
      );
    })
  ));

test("the open card's menu runs a letter once, and an emptied note says it keeps its text", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("Emptied by mistake");
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = openCard(browser);
      const pinned = () =>
        library.client.cards.get(id).then((card) => card.isPinned);
      yield* Effect.promise(() =>
        dialog.getByRole("button", "More actions").click()
      );
      yield* Effect.promise(() =>
        expect(screen.getByRole("menu")).toBeVisible()
      );
      yield* Effect.promise(() => browser.keyboard.press("p"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("menu")).toBeHidden()
      );
      yield* Effect.promise(() => expect.poll(pinned).toBe(true));

      yield* editNote(browser, dialog);
      yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+a"));
      yield* Effect.promise(() => browser.keyboard.press("Backspace"));
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        expect(dialog.getByRole("textbox", "Markdown content")).toHaveText(
          "Emptied by mistake"
        )
      );
      yield* Effect.promise(() =>
        expect(
          screen.getByText(
            "Empty notes aren't saved. The note keeps its last text."
          )
        ).toBeVisible()
      );
      expect(yield* library.read(id)).toBe("Emptied by mistake");
    })
  ));
