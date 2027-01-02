import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { hold, refuse } from "../helpers/answers";
import {
  appPathname,
  composerOf,
  gotoApp,
  newNote,
  noteEditor,
  noteWindow,
} from "../helpers/app";
import type { Browser } from "../helpers/test";
import {
  editNote,
  type EditorLibrary,
  goToEnd,
  NOTE_EDITOR,
} from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

const textsOf = ({ client }: EditorLibrary) =>
  client.cards
    .list({ include: "content", limit: 20 })
    .then(({ items }) => items.map(({ content }) => content));

const toast = (browser: Browser, hasText: string) =>
  browser.locator('[data-slot="toast"]').filter({ hasText });

/** Pastes `text` where the focus is: a headless browser has no clipboard. */
const paste = (browser: Browser, text: string) =>
  Effect.promise(() =>
    browser.evaluate((pasted: string) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", pasted);
      (document.activeElement ?? document.body).dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData,
        })
      );
      return null;
    }, text)
  );

/** Where every card on the page is. */
const places = (browser: Browser) =>
  browser.evaluate(() =>
    Array.from(document.querySelectorAll("main [data-card-id]"), (tile) => {
      const { height, left, top, width } = tile.getBoundingClientRect();
      return [tile.getAttribute("data-card-id"), left, top, width, height].join(
        " "
      );
    })
  );

test("N writes a note over the page that shows, and closing it saves it", ({
  browser,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const editor = noteEditor(browser);
      yield* gotoApp(browser, "/tags");
      const byEscape = generateTestContent("Closed by Escape");
      const byClick = generateTestContent("Closed by a click outside");
      for (const [text, close] of [
        [byEscape, () => browser.keyboard.press("Escape")],
        [
          byClick,
          async () => {
            await browser.mouse.move(5, 5);
            await browser.mouse.down();
            await browser.mouse.up();
          },
        ],
      ] as const) {
        yield* Effect.promise(() => browser.keyboard.press("n"));
        yield* Effect.promise(() => expect(editor).toBeFocused());
        expect(appPathname(yield* Effect.promise(() => browser.url()))).toBe(
          "/tags"
        );
        yield* Effect.promise(() => browser.keyboard.type(text));
        yield* Effect.promise(close);
        yield* Effect.promise(() => expect(noteWindow(browser)).toHaveCount(0));
        yield* Effect.promise(() =>
          expect.poll(() => textsOf(library)).toContain(text)
        );
      }

      // An empty one closes without a card.
      const before = (yield* Effect.promise(() => textsOf(library))).length;
      yield* Effect.promise(() => browser.keyboard.press("n"));
      yield* Effect.promise(() => expect(editor).toBeFocused());
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(noteWindow(browser)).toHaveCount(0));
      expect((yield* Effect.promise(() => textsOf(library))).length).toBe(
        before
      );
    })
  ));

test("Discard throws a new note away, and Undo brings it back", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      const text = generateTestContent("Thrown away");
      const discard = noteWindow(browser).getByRole("button", "Discard");
      const editor = yield* newNote({ browser, screen });
      yield* Effect.promise(() => expect(discard).toHaveCount(0));
      yield* Effect.promise(() => editor.fill(text));
      yield* Effect.promise(() => discard.click());
      yield* Effect.promise(() => expect(noteWindow(browser)).toHaveCount(0));
      yield* Effect.promise(() =>
        toast(browser, "Note discarded").getByRole("button", "Undo").click()
      );
      yield* Effect.promise(() => expect(editor).toHaveText(text));
      yield* Effect.promise(() => discard.click());
      yield* Effect.promise(() => expect(noteWindow(browser)).toHaveCount(0));
      yield* newNote({ browser, screen });
      yield* Effect.promise(() => expect(editor).toHaveText(""));
      expect(yield* Effect.promise(() => textsOf(library))).not.toContain(text);
    })
  ));

test("Undo pressed while the window still closes puts the caret back in the note", ({
  browser,
  screen,
  library: _,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* gotoApp(browser, "/");
      // The first note after a page load starts in the editor's stand-in.
      const editor = yield* newNote({ browser, screen });
      yield* Effect.promise(() => browser.keyboard.type("Kept"));
      yield* Effect.promise(() => expect(editor).toHaveText("Kept"));
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          const press = (name: string) => {
            const button = [...document.querySelectorAll("button")].findLast(
              ({ textContent }) => textContent === name
            );
            button?.focus();
            button?.click();
            return button !== undefined;
          };
          press("Discard");
          // The next frames: too soon for the window to have gone.
          const undo = () => {
            if (!press("Undo")) {
              requestAnimationFrame(undo);
            }
          };
          requestAnimationFrame(undo);
          return null;
        })
      );
      yield* Effect.promise(() =>
        expect(toast(browser, "Note discarded")).toHaveCount(0)
      );
      yield* Effect.promise(() => expect(editor).toBeFocused());
      yield* Effect.promise(() => browser.keyboard.type(" on"));
      yield* Effect.promise(() => expect(editor).toHaveText("Kept on"));
    })
  ));

test("Edit writes a saved note over its card: it saves itself, Done goes back, and the grid never moves", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const marker = generateTestContent("Edited note");
      const id = yield* library.create(marker);
      const card = yield* library.open(id);
      const text = card.getByRole("textbox", "Markdown content");
      // The card only shows the note.
      yield* Effect.promise(() =>
        expect(text).toHaveAttribute("aria-readonly", "true")
      );
      const before = yield* Effect.promise(() => places(browser));
      expect(before.length).toBeGreaterThan(1);

      yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+e"));
      const window = noteWindow(browser);
      yield* Effect.promise(() => expect(noteEditor(browser)).toBeFocused());
      yield* goToEnd(browser, NOTE_EDITOR);
      yield* Effect.promise(() => browser.keyboard.type(" written"));
      yield* Effect.promise(() =>
        expect.poll(() => runSpec(library.read(id))).toBe(`${marker} written`)
      );
      // Only the note is there: its details stay with the card.
      yield* Effect.promise(() =>
        expect(window.getByRole("textbox")).toHaveCount(1)
      );
      yield* Effect.promise(() => browser.keyboard.type(" at once"));
      yield* Effect.promise(() => window.getByRole("button", "Done").click());
      yield* Effect.promise(() => expect(window).toHaveCount(0));
      yield* Effect.promise(() =>
        expect(text).toHaveText(`${marker} written at once`)
      );
      yield* Effect.promise(() =>
        expect
          .poll(() => runSpec(library.read(id)))
          .toBe(`${marker} written at once`)
      );
      expect(yield* Effect.promise(() => places(browser))).toEqual(before);

      // Escape closes the window first, then the card.
      yield* editNote(browser, card);
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(window).toHaveCount(0));
      yield* Effect.promise(() => expect(card).toBeVisible());
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toHaveCount(0)
      );
    })
  ));

test("Escape closes the link box and the slash menu before the note's window", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create(generateTestContent("Menus"));
      const window = yield* library.edit(id);
      yield* goToEnd(browser, NOTE_EDITOR);
      yield* Effect.promise(() => browser.keyboard.press("Shift+ArrowLeft"));
      yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+k"));
      const link = screen.getByRole("textbox", "Link URL");
      yield* Effect.promise(() => expect(link).toBeVisible());
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(link).toBeHidden());
      yield* Effect.promise(() => expect(window).toBeVisible());

      yield* goToEnd(browser, NOTE_EDITOR);
      yield* Effect.promise(() => browser.keyboard.press("Enter"));
      yield* Effect.promise(() => browser.keyboard.type("/"));
      const menu = screen.getByRole("listbox", "Formatting commands");
      yield* Effect.promise(() => expect(menu).toBeVisible());
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() => expect(menu).toBeHidden());
      yield* Effect.promise(() => expect(window).toBeVisible());
    })
  ));

test("a to-do ticks in the open card without Edit, and the card's keys go on", ({
  browser,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const id = yield* library.create("Shopping\n\n- [ ] Bread\n- [ ] Milk");
      const card = yield* library.open(id);
      const milk = card.getByRole("checkbox").nth(1);
      yield* Effect.promise(() => milk.click());
      yield* Effect.promise(() =>
        expect.poll(() => runSpec(library.read(id))).toContain("- [x] Milk")
      );
      yield* Effect.promise(() => expect(noteWindow(browser)).toHaveCount(0));
      yield* Effect.promise(() => browser.keyboard.press("f"));
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            library.client.cards.get(id).then((saved) => saved.isFavorited)
          )
          .toBe(true)
      );
      expect(yield* library.read(id)).toContain("- [ ] Bread");
    })
  ));

test("a link pasted on the library saves at once and can be undone; other text opens a new note", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const url = `https://example.com/pasted?run=${Date.now()}`;
      const links = () =>
        library.client.cards
          .list({ limit: 20 })
          .then(({ items }) => items.filter((item) => item.url === url).length);
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => expect(composerOf(screen)).toBeVisible());
      yield* paste(browser, url);
      const saved = toast(browser, "Link saved");
      yield* Effect.promise(() => expect(saved).toBeVisible());
      expect(yield* Effect.promise(links)).toBe(1);
      yield* Effect.promise(() => expect(noteWindow(browser)).toHaveCount(0));
      yield* Effect.promise(() => saved.getByRole("button", "Undo").click());
      yield* Effect.promise(() => expect.poll(links).toBe(0));

      const text = generateTestContent("Pasted words");
      yield* paste(browser, text);
      yield* Effect.promise(() => expect(noteEditor(browser)).toHaveText(text));
      yield* Effect.promise(() => browser.keyboard.press("Escape"));
      yield* Effect.promise(() =>
        expect.poll(() => textsOf(library)).toContain(text)
      );
    })
  ));

for (const how of ["closing the card", "moving to another card"] as const) {
  test(`a save refused after ${how} keeps the text for when it opens again`, ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* library.create(generateTestContent("Neighbour"));
        const marker = generateTestContent("Refused late");
        const id = yield* library.create(marker);
        const card = yield* library.open(id);
        yield* editNote(browser, card);
        yield* goToEnd(browser, NOTE_EDITOR);
        const outage = yield* refuse(browser, "PATCH", `/v1/cards/${id}`, 400);
        const slow = yield* hold(browser, "PATCH", `/v1/cards/${id}`);
        yield* Effect.promise(() => browser.keyboard.type(" kept"));
        yield* Effect.promise(() =>
          browser.keyboard.press("ControlOrMeta+Enter")
        );
        yield* Effect.promise(() =>
          expect.poll(() => slow.waiting.length).toBe(1)
        );
        yield* Effect.promise(() => expect(noteWindow(browser)).toHaveCount(0));
        yield* Effect.promise(() =>
          browser.keyboard.press(
            how === "closing the card" ? "Escape" : "ArrowRight"
          )
        );
        yield* Effect.promise(() =>
          how === "closing the card"
            ? expect(card).toHaveCount(0)
            : expect(browser).not.toHaveURL(new RegExp(id))
        );
        slow.send();
        const failed = toast(browser, "Failed to save changes");
        yield* Effect.promise(() => expect(failed).toBeVisible());
        yield* outage.works;
        yield* Effect.promise(() => failed.getByRole("button", "Open").click());
        yield* Effect.promise(() =>
          expect(
            screen.getByRole("dialog").getByRole("textbox", "Markdown content")
          ).toHaveText(`${marker} kept`)
        );
        yield* Effect.promise(() =>
          expect.poll(() => runSpec(library.read(id))).toBe(`${marker} kept`)
        );
      })
    ));
}

test("on a phone the note's window is a sheet with the library above it", ({
  browser,
  screen,
  webAccount: _signedIn,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* Effect.promise(() =>
        browser.setViewport({ height: 844, width: 390 })
      );
      yield* gotoApp(browser, "/");
      yield* newNote({ browser, screen });
      const box = () =>
        browser.evaluate(() => {
          const sheet = document
            .querySelector("[data-note-window]")
            ?.getBoundingClientRect();
          return sheet
            ? [sheet.left, sheet.right, sheet.bottom, sheet.top > 0]
            : null;
        });
      yield* Effect.promise(() =>
        expect.poll(box).toEqual([0, 390, 844, true])
      );
    })
  ));
