import { Effect } from "effect";
import { runSpec } from "../effect/suite";
import {
  gotoApp,
  newNote,
  noteEditor,
  noteWindow,
  reloadApp,
} from "../helpers/app";
import { describe } from "../helpers/test";
import { NOTE_EDITOR, goToEnd } from "./editor-library";
import { expect, generateTestContent, test } from "./fixtures";

describe("Markdown editor: keyboard and slash commands", () => {
  test("slash commands work by keyboard inside a dialog", ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        const id = yield* library.create(generateTestContent("Slash"));
        const dialog = yield* library.edit(id);
        const blocks = noteEditor(browser);
        yield* goToEnd(browser, NOTE_EDITOR);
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
          screen.getByRole("option", /Heading 2/).waitFor({ state: "visible" })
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
          dialog.getByRole("checkbox", "Water plants", { exact: false }).check()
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

        yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+z"));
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
          dialog.getByRole("checkbox", "Water plants", { exact: false }).check()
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

  test("a new note's slash menu isn't covered or cut off", ({
    browser,
    screen,
    library,
  }) =>
    runSpec(
      Effect.gen(function* () {
        yield* gotoApp(browser, "/");
        yield* library.createMany(
          Array.from({ length: 12 }, () => ({
            content: generateTestContent("Neighbour"),
          }))
        );
        yield* reloadApp(browser);
        const blocks = yield* newNote({ browser, screen });
        const composer = noteWindow(browser);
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
          expect(browser.locator(`${NOTE_EDITOR} h3`)).toHaveText("On top")
        );

        yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+a"));
        yield* Effect.promise(() => browser.keyboard.press("ControlOrMeta+k"));
        yield* Effect.promise(() =>
          screen.getByRole("textbox", "Link URL").waitFor({ state: "visible" })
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
});
