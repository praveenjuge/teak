import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { hold, pretend } from "../helpers/answers";
import { gotoApp, reloadApp } from "../helpers/app";
import { pageIdle } from "../helpers/test";
import { type EditorLibrary, getBlockEditor } from "./editor-library";
import { expect, test } from "./fixtures";

const SAVE = "ControlOrMeta+Enter";

/** The newest notes' texts; the list itself leaves them out. */
const newestTexts = ({ client }: EditorLibrary, limit: number) =>
  client.cards
    .list({ limit, type: "text" })
    .then(({ items }) =>
      Promise.all(items.map(({ id }) => client.cards.get(id)))
    )
    .then((cards) => cards.map(({ content }) => content));

test("a draft outlives a reload, and is forgotten once saved or emptied", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      const composer = getBlockEditor(
        screen.getByRole("group", "Markdown content editor")
      );
      const type = Effect.fnUntraced(function* (text: string) {
        const editor = yield* composer;
        yield* Effect.promise(() => editor.fill(text));
      });
      const shows = Effect.fnUntraced(function* (text: string) {
        yield* reloadApp(browser);
        const editor = yield* composer;
        yield* Effect.promise(() => expect(editor).toHaveText(text));
      });
      yield* type("Half a thought");
      yield* shows("Half a thought");
      yield* type("");
      yield* shows("");
      yield* type("A whole thought");
      // Until it is on the server, leaving would ask first.
      yield* Effect.promise(() => browser.keyboard.press(SAVE));
      yield* Effect.promise(() =>
        expect(
          browser.locator('[data-slot="toast"]').getByText("Saved", {
            exact: true,
          })
        ).toBeVisible()
      );
      yield* pageIdle(browser);
      yield* shows("");
      const [newest, before] = yield* Effect.promise(() =>
        newestTexts(library, 2)
      );
      expect(newest).toBe("A whole thought");
      expect(before).not.toBe("A whole thought");
    })
  ));

test("notes saved one after another wait their turn, and a held save key saves one", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      const slow = yield* hold(browser, "POST", "/v1/cards");
      const editor = yield* getBlockEditor(
        screen.getByRole("group", "Markdown content editor")
      );
      const save = Effect.fnUntraced(function* (text: string) {
        yield* Effect.promise(() => editor.fill(text));
        yield* Effect.promise(() => browser.keyboard.press(SAVE));
        yield* Effect.promise(() => browser.keyboard.press(SAVE));
        yield* Effect.promise(() => expect(editor).toHaveText(""));
      });
      yield* save("First of two");
      yield* Effect.promise(() =>
        expect.poll(() => slow.waiting.length).toBe(1)
      );
      yield* save("Second of two");
      expect(slow.waiting).toHaveLength(1);
      yield* Effect.promise(() =>
        expect
          .poll(() => {
            slow.send();
            return newestTexts(library, 2);
          })
          .toEqual(["Second of two", "First of two"])
      );
    })
  ));

test("a link in Trash isn't saved again: the notification offers to restore it", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const url = "https://example.com/thrown-away";
      const id = yield* library.create(url, { cardType: "link", url });
      yield* Effect.promise(() => library.client.cards.delete(id));
      yield* gotoApp(browser, "/");
      const editor = yield* getBlockEditor(
        screen.getByRole("group", "Markdown content editor")
      );
      yield* Effect.promise(() => editor.fill(url));
      yield* Effect.promise(() => browser.keyboard.press(SAVE));
      const toast = browser.locator('[data-slot="toast"]');
      const inTrash = toast.filter({ hasText: "This link is in Trash" });
      yield* Effect.promise(() => expect(inTrash).toBeVisible());
      yield* Effect.promise(() => expect(editor).toHaveText(url));
      yield* Effect.promise(() =>
        inTrash.getByRole("button", "Restore").click()
      );
      yield* Effect.promise(() =>
        expect(
          toast.filter({ hasText: "Restored from Trash · Moved to the top" })
        ).toBeVisible()
      );
      yield* Effect.promise(() => expect(editor).toHaveText(""));
      const card = yield* Effect.promise(() => library.client.cards.get(id));
      expect(card.url).toBe(url);
    })
  ));

test("New runs its letters: U picks files and N opens the composer", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/tags");
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          const { click } = HTMLInputElement.prototype;
          HTMLInputElement.prototype.click = function pick() {
            if (this.type === "file") {
              document.title = "Picking files";
            } else {
              click.call(this);
            }
          };
          return null;
        })
      );
      const menu = screen.getByRole("menu");
      const open = Effect.gen(function* () {
        yield* Effect.promise(() =>
          screen
            .getByRole("navigation", "Menu")
            .getByRole("button", "New")
            .click()
        );
        yield* Effect.promise(() => expect(menu).toBeVisible());
      });
      yield* open;
      yield* Effect.promise(() => browser.keyboard.press("u"));
      yield* Effect.promise(() => expect(menu).toBeHidden());
      yield* Effect.promise(() =>
        expect.poll(() => browser.title()).toBe("Picking files")
      );
      yield* open;
      yield* Effect.promise(() => browser.keyboard.press("n"));
      yield* Effect.promise(() => expect(menu).toBeHidden());
      yield* Effect.promise(() =>
        expect(
          screen
            .getByRole("group", "Markdown content editor")
            .getByRole("textbox", "Markdown content")
        ).toBeFocused()
      );
    })
  ));

const countOf = ({ client }: EditorLibrary, type: "document" | "image") =>
  client.cards.list({ limit: 100, type }).then(({ items }) => items.length);

const drop = (count: number) => {
  const files = new DataTransfer();
  for (let index = 0; index < count; index += 1) {
    files.items.add(
      new File([`note ${index}`], `note-${index}.txt`, { type: "text/plain" })
    );
  }
  for (const type of ["dragenter", "dragover", "drop"]) {
    document.body.dispatchEvent(
      new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        dataTransfer: files,
      })
    );
  }
  return null;
};

test("more than 20 files at once skips the rest and says so, and a full plan offers Upgrade", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      const toast = browser.locator('[data-slot="toast"]');
      const before = yield* Effect.promise(() => countOf(library, "document"));
      yield* Effect.promise(() => browser.evaluate(drop, 22));
      yield* Effect.promise(() =>
        expect(
          toast.filter({
            hasText:
              "Uploaded 20 files. 2 files were skipped. You can upload up to 20 at a time.",
          })
        ).toBeVisible({ timeout: 30_000 })
      );
      expect(yield* Effect.promise(() => countOf(library, "document"))).toBe(
        before + 20
      );

      yield* pretend(browser, "POST", "/v1/uploads", {
        json: { code: "CARD_LIMIT_REACHED", error: "Card limit reached" },
        status: 409,
      });
      yield* Effect.promise(() => browser.evaluate(drop, 1));
      const full = toast.filter({ hasText: "Free card limit reached" });
      yield* Effect.promise(() => expect(full).toBeVisible());
      yield* Effect.promise(() => full.getByRole("button", "Upgrade").click());
      yield* Effect.promise(() =>
        expect(screen.getByRole("heading", "Plan").first()).toBeVisible()
      );
      expect(yield* Effect.promise(() => browser.url())).toContain(
        "/app/settings/plan"
      );
    })
  ));

test("a pasted picture becomes a card, or the open link's picture", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const url = "https://example.com/pasted-over";
      const id = yield* library.create(url, { cardType: "link", url });
      const pictures = () => countOf(library, "image");
      const before = yield* Effect.promise(pictures);
      const paste = Effect.promise(() =>
        browser.evaluate(() => {
          const canvas = document.createElement("canvas");
          canvas.getContext("2d")?.fillRect(0, 0, 200, 100);
          const [, data = ""] = canvas.toDataURL("image/png").split(",");
          const bytes = Uint8Array.from(atob(data), (char) =>
            char.charCodeAt(0)
          );
          const clipboardData = new DataTransfer();
          clipboardData.items.add(
            new File([bytes], "pasted.png", { type: "image/png" })
          );
          (document.activeElement ?? document.body).dispatchEvent(
            new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData,
            })
          );
          return null;
        })
      );
      yield* gotoApp(browser, `/?card=${id}`);
      const dialog = screen.getByRole("dialog");
      yield* Effect.promise(() => expect(dialog).toBeVisible());
      const toast = browser.locator('[data-slot="toast"]');
      yield* Effect.promise(() => dialog.focus());
      yield* paste;
      yield* Effect.promise(() =>
        expect(toast.filter({ hasText: "Image replaced" })).toBeVisible()
      );
      expect(yield* Effect.promise(pictures)).toBe(before);

      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(dialog).toBeHidden());
      yield* paste;
      yield* Effect.promise(() => expect.poll(pictures).toBe(before + 1));
    })
  ));
