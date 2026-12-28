import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import { reloadApp } from "../helpers/app";
import { describe } from "../helpers/test";
import {
  COMPOSER_EDITOR,
  DIALOG_EDITOR,
  getBlockEditor,
  goToEnd,
  pasteMarkdown,
} from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

describe(
  "Markdown editor: keyboard and slash commands",
  {
    trace: "on",
    video: "retain-on-failure",
  },
  () => {
    test("slash commands work by keyboard inside a dialog", ({
      browser,
      screen,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const id = yield* library.create(generateTestContent("Slash"));
          const dialog = yield* library.open(id);
          const blocks = yield* getBlockEditor(dialog);
          yield* goToEnd(browser, DIALOG_EDITOR);
          yield* Effect.promise(() => blocks.press("Enter"));
          yield* Effect.promise(() => blocks.pressSequentially("/zzzzz"));
          yield* Effect.promise(() =>
            expect(screen.getByRole("listbox")).toHaveCount(0)
          );
          yield* Effect.promise(() =>
            expect(blocks).not.toHaveAttribute("aria-controls", /.+/)
          );
          yield* Effect.promise(() =>
            expect(blocks).not.toHaveAttribute("aria-activedescendant", /.+/)
          );
          for (const _character of "zzzzz") {
            yield* Effect.promise(() => blocks.press("Backspace"));
          }
          yield* Effect.promise(() => blocks.pressSequentially("heading"));
          yield* Effect.promise(() =>
            screen
              .getByRole("option", /Heading 2/)
              .waitFor({ state: "visible" })
          );
          yield* Effect.promise(() => blocks.press("ArrowDown"));
          yield* Effect.promise(() => blocks.press("Enter"));
          yield* Effect.promise(() =>
            blocks.pressSequentially("Keyboard heading")
          );
          yield* Effect.promise(() =>
            expect(
              dialog.getByRole("heading", {
                name: "Keyboard heading",
                level: 2,
                exact: false,
              })
            ).toBeVisible()
          );
          yield* Effect.promise(() => blocks.press("ControlOrMeta+Enter"));
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toContain("## Keyboard heading")
          );
        })
      ));

    test("typing supports undo and redo without block movement controls", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const marker = generateTestContent("Undo");
          const id = yield* library.create(`${marker}\n\nFirst\n\nSecond`);
          const dialog = yield* library.open(id);
          const blocks = yield* getBlockEditor(dialog);
          yield* goToEnd(browser, DIALOG_EDITOR);
          yield* Effect.promise(() => blocks.pressSequentially(" edited"));
          yield* Effect.promise(() =>
            expect(blocks).toHaveText(`${marker} First Second edited`)
          );
          yield* Effect.promise(() => blocks.press("ControlOrMeta+z"));
          yield* Effect.promise(() =>
            expect(blocks).toHaveText(`${marker} First Second`)
          );
          yield* Effect.promise(() => blocks.press("ControlOrMeta+Shift+z"));
          yield* Effect.promise(() =>
            expect(blocks).toHaveText(`${marker} First Second edited`)
          );
          yield* Effect.promise(() =>
            expect(
              dialog.getByLabel("Drag block", { exact: false })
            ).toHaveCount(0)
          );
          yield* Effect.promise(() => blocks.press("ControlOrMeta+Enter"));
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toBe(`${marker}\n\nFirst\n\nSecond edited`)
          );
        })
      ));

    test("task toggles persist as Markdown", ({ library }) =>
      runSpec(
        Effect.gen(function* () {
          const id = yield* library.create("# Tasks\n\n- [ ] Pending");
          const dialog = yield* library.open(id);
          yield* Effect.promise(() => dialog.getByRole("checkbox").check());
          yield* Effect.promise(() =>
            expect(dialog.getByText("Saved")).toBeVisible()
          );
          yield* Effect.promise(() =>
            expect
              .poll(() => runSpec(library.read(id)))
              .toContain("- [x] Pending")
          );
        })
      ));

    test("a ticked item moves below the open ones, and undo puts it back", ({
      browser,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const before =
            "# Chores\n\n- [ ] Water plants\n- [ ] Buy milk\n- [ ] Call home";
          const after =
            "# Chores\n\n- [ ] Buy milk\n- [ ] Call home\n- [x] Water plants";
          const id = yield* library.create(before);
          const dialog = yield* library.open(id);
          const firstItem = () => dialog.getByRole("checkbox").first();
          yield* Effect.promise(() =>
            dialog
              .getByRole("checkbox", "Water plants", { exact: false })
              .check()
          );
          yield* Effect.promise(() =>
            expect(firstItem()).toHaveAttribute(
              "aria-label",
              "Task item checkbox for Buy milk"
            )
          );
          yield* Effect.promise(() =>
            expect.poll(() => runSpec(library.read(id))).toBe(after)
          );

          yield* Effect.promise(() =>
            browser.keyboard.press("ControlOrMeta+z")
          );
          yield* Effect.promise(() =>
            expect(firstItem()).toHaveAttribute(
              "aria-label",
              "Task item checkbox for Water plants"
            )
          );
          yield* Effect.promise(() => expect(firstItem()).not.toBeChecked());
          yield* Effect.promise(() =>
            expect.poll(() => runSpec(library.read(id))).toBe(before)
          );

          yield* Effect.promise(() =>
            dialog
              .getByRole("checkbox", "Water plants", { exact: false })
              .check()
          );
          yield* Effect.promise(() =>
            expect.poll(() => runSpec(library.read(id))).toBe(after)
          );
          yield* Effect.promise(() => browser.keyboard.press("Escape"));
          yield* Effect.promise(() => expect(dialog).toBeHidden());
          const reopened = yield* library.open(id);
          yield* Effect.promise(() =>
            expect(reopened.getByRole("checkbox").first()).toHaveAttribute(
              "aria-label",
              "Task item checkbox for Buy milk"
            )
          );
        })
      ));

    test("compact slash controls change the draft without submitting it", ({
      browser,
      screen,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const count = () =>
            Effect.promise(() => library.client.cards.list({})).pipe(
              Effect.map((value) => value.items.length)
            );
          const before = yield* count();
          const composer = screen.getByRole("group", "Markdown content editor");
          yield* pasteMarkdown(browser, COMPOSER_EDITOR, "First\n\nSecond");
          const blocks = yield* getBlockEditor(composer);
          yield* goToEnd(browser, COMPOSER_EDITOR);
          yield* Effect.promise(() => blocks.press("Enter"));
          yield* Effect.promise(() => blocks.pressSequentially("/heading"));
          yield* Effect.promise(() =>
            composer.getByRole("option", "Heading 2").click()
          );
          yield* Effect.promise(() =>
            blocks.pressSequentially("Draft heading")
          );
          yield* Effect.promise(() =>
            expect(browser.locator(`${COMPOSER_EDITOR} h2`)).toHaveText(
              "Draft heading"
            )
          );
          yield* Effect.promise(() =>
            expect(
              composer.getByRole("button", "Move block up", { exact: false })
            ).toHaveCount(0)
          );
          yield* Effect.promise(() =>
            expect(screen.getByRole("button", "Save")).toBeEnabled()
          );
          expect(yield* count()).toBe(before);
        })
      ));

    test("the composer's slash menu opens over the cards around it", ({
      browser,
      screen,
      library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          yield* library.createMany(
            Array.from({ length: 12 }, () => ({
              content: generateTestContent("Neighbour"),
            }))
          );
          yield* reloadApp(browser);
          const composer = screen.getByRole("group", "Markdown content editor");
          yield* goToEnd(browser, COMPOSER_EDITOR);
          const blocks = yield* getBlockEditor(composer);
          yield* Effect.promise(() => blocks.pressSequentially("/"));
          yield* Effect.promise(() =>
            composer.getByRole("option", "Heading 3").waitFor({
              state: "visible",
            })
          );
          const covered = () =>
            browser.evaluate(() => {
              const list = document.querySelector('[role="listbox"]');
              const room = list?.parentElement?.getBoundingClientRect();
              return [...(list?.children ?? [])].flatMap((option) => {
                const { bottom, left, top, width } =
                  option.getBoundingClientRect();
                if (!room || top < room.top || bottom > room.bottom) {
                  return [];
                }
                const hit = document.elementFromPoint(
                  left + width / 2,
                  (top + bottom) / 2
                );
                return option.contains(hit) ? [] : [option.textContent];
              });
            });
          yield* Effect.promise(() => expect.poll(covered).toEqual([]));
          yield* Effect.promise(() =>
            composer.getByRole("option", "Heading 3").click()
          );
          yield* Effect.promise(() => blocks.pressSequentially("On top"));
          yield* Effect.promise(() =>
            expect(browser.locator(`${COMPOSER_EDITOR} h3`)).toHaveText(
              "On top"
            )
          );

          yield* Effect.promise(() =>
            browser.keyboard.press("ControlOrMeta+a")
          );
          yield* Effect.promise(() =>
            browser.keyboard.press("ControlOrMeta+k")
          );
          yield* Effect.promise(() =>
            screen
              .getByRole("textbox", "Link URL")
              .waitFor({ state: "visible" })
          );
          const cutOff = () =>
            browser.evaluate(() =>
              [
                ...document.querySelectorAll(
                  ".teak-editor-formatting :is(button, input)"
                ),
              ].flatMap((control) => {
                const { height, left, top, width } =
                  control.getBoundingClientRect();
                const middle = top + height / 2;
                return [left + 6, left + width - 6].every((x) =>
                  control.contains(document.elementFromPoint(x, middle))
                )
                  ? []
                  : [control.getAttribute("aria-label") ?? control.textContent];
              })
            );
          yield* Effect.promise(() => expect.poll(cutOff).toEqual([]));
        })
      ));

    test("every slash command shows an icon", ({
      browser,
      screen,
      library: _library,
    }) =>
      runSpec(
        Effect.gen(function* () {
          const composer = screen.getByRole("group", "Markdown content editor");
          const blocks = yield* getBlockEditor(composer);
          yield* Effect.promise(() => blocks.click());
          yield* Effect.promise(() => blocks.pressSequentially("/"));
          yield* Effect.promise(() =>
            screen.getByRole("option", "Table").waitFor({ state: "visible" })
          );
          const options = browser.locator('[role="listbox"] [role="option"]');
          const total = yield* Effect.promise(() => options.count());
          expect(total).toBeGreaterThan(10);
          yield* Effect.promise(() =>
            expect(
              browser.locator('[role="listbox"] [role="option"]:has(svg)')
            ).toHaveCount(total)
          );
        })
      ));
  }
);
