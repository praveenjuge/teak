import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { appPathname, gotoApp, noteEditor } from "../helpers/app";
import type { Browser } from "../helpers/test";
import { expect, test } from "./fixtures";

const FIRST = "Keyboard card one";
const SECOND = "Keyboard card two";
const THIRD = "Keyboard card three";
const TAG = "keyboard-pass";

const pathOf = (browser: Browser) =>
  Effect.map(
    Effect.promise(() => browser.url()),
    appPathname
  );

test("the library works from the keyboard", ({ browser, screen, library }) =>
  runSpec(
    Effect.gen(function* () {
      for (const content of [FIRST, SECOND, THIRD]) {
        yield* library.create(content, { tags: [TAG] });
      }
      const card = (title: string) =>
        screen.getByRole("button", `Text: ${title}`, { exact: false });
      const press = (key: string) =>
        Effect.promise(() => browser.keyboard.press(key));

      yield* gotoApp(browser, `/?tag=${TAG}`);
      yield* Effect.promise(() =>
        expect(card(FIRST)).toBeVisible({ timeout: 30_000 })
      );

      const search = screen.getByRole("combobox");
      yield* press("/");
      yield* Effect.promise(() => expect(search).toBeFocused());
      yield* Effect.promise(() => search.pressSequentially("g t"));
      expect(yield* pathOf(browser)).toBe("/");
      yield* Effect.promise(() => search.fill(""));
      yield* Effect.promise(() =>
        expect(card(FIRST)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(card(SECOND)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() =>
        expect(card(THIRD)).toBeVisible({ timeout: 30_000 })
      );

      yield* Effect.promise(() =>
        browser.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          return null;
        })
      );
      yield* press("j");
      yield* Effect.promise(() => expect(card(THIRD)).toBeFocused());
      yield* Effect.promise(() =>
        expect(card(THIRD)).toHaveAttribute("tabindex", "0")
      );
      yield* Effect.promise(() =>
        expect(card(SECOND)).toHaveAttribute("tabindex", "-1")
      );

      yield* press("ArrowRight");
      yield* Effect.promise(() => expect(card(SECOND)).toBeFocused());
      yield* Effect.promise(() =>
        expect(card(SECOND)).toHaveAttribute("tabindex", "0")
      );
      yield* Effect.promise(() =>
        expect(card(THIRD)).toHaveAttribute("tabindex", "-1")
      );
      yield* press("ArrowLeft");
      yield* Effect.promise(() => expect(card(THIRD)).toBeFocused());
      yield* press("j");
      yield* Effect.promise(() => expect(card(SECOND)).toBeFocused());
      yield* press("k");
      yield* Effect.promise(() => expect(card(THIRD)).toBeFocused());

      yield* press("Enter");
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toBeVisible()
      );
      yield* press("Escape");
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog")).toBeHidden()
      );
      yield* Effect.promise(() => expect(card(THIRD)).toBeFocused());

      yield* press("x");
      yield* press("j");
      yield* press("x");
      yield* Effect.promise(() =>
        expect(
          screen.getByText("2 cards selected", { exact: false })
        ).toBeVisible()
      );
      yield* press("Escape");
      yield* Effect.promise(() =>
        expect(
          screen.getByText("2 cards selected", { exact: false })
        ).toBeHidden()
      );

      yield* Effect.promise(() => expect(card(SECOND)).toBeFocused());
      yield* press("Delete");
      yield* Effect.promise(() =>
        expect(
          screen.getByText("Moved 1 card to Trash", { exact: false })
        ).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => expect(card(SECOND)).toBeHidden());
      yield* Effect.promise(() => expect(card(FIRST)).toBeFocused());
      yield* press("F6");
      yield* press("Tab");
      yield* press("Tab");
      expect(
        yield* Effect.promise(() =>
          browser.evaluate(() => {
            const focused = document.activeElement;
            return `${focused?.textContent} in ${focused?.closest('[data-slot="toast"]')?.textContent}`;
          })
        )
      ).toContain("Undo in Moved 1 card to Trash");
      yield* press("Enter");
      yield* Effect.promise(() =>
        expect(card(SECOND)).toBeVisible({ timeout: 30_000 })
      );

      yield* Effect.promise(() => card(SECOND).focus());
      yield* press("f");
      yield* press("k");
      yield* Effect.promise(() => expect(card(THIRD)).toBeFocused());
      yield* press("e");
      yield* Effect.promise(() =>
        expect(card(THIRD)).toBeHidden({ timeout: 30_000 })
      );
      yield* Effect.promise(() => expect(card(SECOND)).toBeFocused());

      yield* press("?");
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog", "Keyboard shortcuts")).toBeVisible()
      );
      yield* press("/");
      yield* Effect.promise(() =>
        expect(screen.getByRole("dialog", "Keyboard shortcuts")).toBeHidden()
      );
      yield* Effect.promise(() => expect(search).toBeFocused());
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          return null;
        })
      );

      yield* press("?");
      const shortcuts = screen.getByRole("dialog", "Keyboard shortcuts");
      yield* Effect.promise(() => expect(shortcuts).toBeVisible());
      yield* Effect.promise(() =>
        expect(
          shortcuts.getByRole("region", "Cards").getByText("Move to Trash")
        ).toBeVisible()
      );
      yield* press("g");
      yield* press("f");
      yield* Effect.promise(() =>
        expect.poll(() => runSpec(pathOf(browser))).toBe("/favorites")
      );
      yield* Effect.promise(() => expect(shortcuts).toBeHidden());
      yield* Effect.promise(() =>
        expect(card(SECOND)).toBeVisible({ timeout: 30_000 })
      );
      yield* Effect.promise(() => expect(card(FIRST)).toBeHidden());
      yield* press("g");
      yield* press("a");
      yield* Effect.promise(() =>
        expect.poll(() => runSpec(pathOf(browser))).toBe("/archive")
      );
      yield* Effect.promise(() =>
        expect(card(THIRD)).toBeVisible({ timeout: 30_000 })
      );

      yield* press("n");
      // The note opens over the page that shows.
      yield* Effect.promise(() =>
        expect(noteEditor(browser)).toBeFocused({ timeout: 30_000 })
      );
      expect(yield* pathOf(browser)).toBe("/archive");
      yield* press("Escape");
      yield* Effect.promise(() => expect(noteEditor(browser)).toHaveCount(0));

      // U opens the file picker, as New > Upload files does. (Last:
      // the picker takes focus from the page.) Headless Chromium dismisses the
      // picker at once, which fires `cancel` on the input and makes the app
      // remove it, so the node is gone before any count. Observe that cancel.
      yield* Effect.promise(() =>
        browser.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          const tracked = window as unknown as { __filePickerCancels: number };
          tracked.__filePickerCancels = 0;
          document.addEventListener(
            "cancel",
            (event) => {
              if (
                event.target instanceof HTMLInputElement &&
                event.target.type === "file"
              ) {
                tracked.__filePickerCancels += 1;
              }
            },
            { capture: true }
          );
          return null;
        })
      );
      yield* press("u");
      yield* Effect.promise(() =>
        expect
          .poll(() =>
            browser.evaluate(
              () =>
                (window as unknown as { __filePickerCancels: number })
                  .__filePickerCancels
            )
          )
          .toBe(1)
      );
    })
  ));

test("Escape closes a card whose dialog is still loading, and focus returns to it", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      yield* library.create(FIRST, { tags: [TAG] });
      let delay = 0;
      yield* Effect.promise(() =>
        browser.route(/OpenCard-.*\.js/u, (route) =>
          runSpec(
            Effect.gen(function* () {
              yield* Effect.sleep(delay);
              yield* Effect.promise(() => route.fallback());
            })
          )
        )
      );
      const card = screen.getByRole("button", `Text: ${FIRST}`, {
        exact: false,
      });
      // The outline hands over to the card's own dialog around the key press.
      for (delay of [0, 60, 120, 250, 400]) {
        yield* gotoApp(browser, `/?tag=${TAG}`);
        yield* Effect.promise(() =>
          expect(card).toBeVisible({ timeout: 30_000 })
        );
        yield* Effect.promise(() => card.press("Enter"));
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog")).toBeVisible()
        );
        yield* Effect.promise(() => browser.keyboard.press("Escape"));
        yield* Effect.promise(() =>
          expect(screen.getByRole("dialog")).toBeHidden()
        );
        yield* Effect.promise(() => expect(card).toBeFocused());
      }
    })
  ));

test("archiving from a card's menu or by its key moves the focus to the next card", ({
  browser,
  screen,
  library,
}) =>
  runSpec(
    Effect.gen(function* () {
      const ids: string[] = [];
      for (const name of ["Third", "Second", "First"]) {
        ids.unshift(yield* library.create(`${name} to leave`));
      }
      const [first, second, third] = ids;
      const card = (id?: string) => browser.locator(`[data-card-id="${id}"]`);
      yield* gotoApp(browser, "/");
      yield* Effect.promise(() => card(first).focus());
      yield* Effect.promise(() => browser.keyboard.press("Shift+F10"));
      yield* Effect.promise(() =>
        expect(
          screen.getByRole("menuitem", "Archive", { exact: false })
        ).toBeVisible()
      );
      yield* Effect.promise(() => browser.keyboard.press("e"));
      yield* Effect.promise(() => expect(card(first)).toHaveCount(0));
      yield* Effect.promise(() => expect(card(second)).toBeFocused());
      yield* Effect.promise(() => browser.keyboard.press("e"));
      yield* Effect.promise(() => expect(card(second)).toHaveCount(0));
      yield* Effect.promise(() => expect(card(third)).toBeFocused());
    })
  ));
