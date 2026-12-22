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

describe("Markdown editor: keyboard and slash commands", {
  trace: "on",
  video: "retain-on-failure",
}, () => {
  test("slash commands work by keyboard inside a dialog", async ({
    browser,
    screen,
    library,
  }) => {
    const id = await library.create(generateTestContent("Slash"));
    const dialog = await library.open(id);
    const blocks = await getBlockEditor(dialog);
    await goToEnd(browser, DIALOG_EDITOR);
    await blocks.press("Enter");
    await blocks.pressSequentially("/zzzzz");
    await expect(screen.getByRole("listbox")).toHaveCount(0);
    await expect(blocks).not.toHaveAttribute("aria-controls", /.+/);
    await expect(blocks).not.toHaveAttribute("aria-activedescendant", /.+/);
    for (const _character of "zzzzz") {
      await blocks.press("Backspace");
    }
    await blocks.pressSequentially("heading");
    await screen.getByRole("option", /Heading 2/).waitFor({ state: "visible" });
    await blocks.press("ArrowDown");
    await blocks.press("Enter");
    await blocks.pressSequentially("Keyboard heading");
    await expect(
      dialog.getByRole("heading", {
        name: "Keyboard heading",
        level: 2,
        exact: false,
      })
    ).toBeVisible();
    await blocks.press("ControlOrMeta+Enter");
    await expect.poll(() => library.read(id)).toContain("## Keyboard heading");
  });

  test("typing supports undo and redo without block movement controls", async ({
    browser,
    library,
  }) => {
    const marker = generateTestContent("Undo");
    const id = await library.create(`${marker}\n\nFirst\n\nSecond`);
    const dialog = await library.open(id);
    const blocks = await getBlockEditor(dialog);
    await goToEnd(browser, DIALOG_EDITOR);
    await blocks.pressSequentially(" edited");
    await expect(blocks).toHaveText(`${marker} First Second edited`);
    await blocks.press("ControlOrMeta+z");
    await expect(blocks).toHaveText(`${marker} First Second`);
    await blocks.press("ControlOrMeta+Shift+z");
    await expect(blocks).toHaveText(`${marker} First Second edited`);
    await expect(dialog.getByLabel("Drag block", { exact: false })).toHaveCount(
      0
    );
    await blocks.press("ControlOrMeta+Enter");
    await expect
      .poll(() => library.read(id))
      .toBe(`${marker}\n\nFirst\n\nSecond edited`);
  });

  test("task toggles persist as Markdown", async ({ library }) => {
    const id = await library.create("# Tasks\n\n- [ ] Pending");
    const dialog = await library.open(id);
    await dialog.getByRole("checkbox").check();
    await expect(dialog.getByText("Saved")).toBeVisible();
    await expect.poll(() => library.read(id)).toContain("- [x] Pending");
  });

  test("a ticked item moves below the open ones, and undo puts it back", async ({
    browser,
    library,
  }) => {
    const before =
      "# Chores\n\n- [ ] Water plants\n- [ ] Buy milk\n- [ ] Call home";
    const after =
      "# Chores\n\n- [ ] Buy milk\n- [ ] Call home\n- [x] Water plants";
    const id = await library.create(before);
    const dialog = await library.open(id);
    const firstItem = () => dialog.getByRole("checkbox").first();
    await dialog
      .getByRole("checkbox", "Water plants", { exact: false })
      .check();
    await expect(firstItem()).toHaveAttribute(
      "aria-label",
      "Task item checkbox for Buy milk"
    );
    await expect.poll(() => library.read(id)).toBe(after);

    await browser.keyboard.press("ControlOrMeta+z");
    await expect(firstItem()).toHaveAttribute(
      "aria-label",
      "Task item checkbox for Water plants"
    );
    await expect(firstItem()).not.toBeChecked();
    await expect.poll(() => library.read(id)).toBe(before);

    await dialog
      .getByRole("checkbox", "Water plants", { exact: false })
      .check();
    await expect.poll(() => library.read(id)).toBe(after);
    await browser.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    const reopened = await library.open(id);
    await expect(reopened.getByRole("checkbox").first()).toHaveAttribute(
      "aria-label",
      "Task item checkbox for Buy milk"
    );
  });

  test("compact slash controls change the draft without submitting it", async ({
    browser,
    screen,
    library,
  }) => {
    const count = async () =>
      (await library.client.cards.list({})).items.length;
    const before = await count();
    const composer = screen.getByRole("group", "Markdown content editor");
    await pasteMarkdown(browser, COMPOSER_EDITOR, "First\n\nSecond");
    const blocks = await getBlockEditor(composer);
    await goToEnd(browser, COMPOSER_EDITOR);
    await blocks.press("Enter");
    await blocks.pressSequentially("/heading");
    await composer.getByRole("option", "Heading 2").click();
    await blocks.pressSequentially("Draft heading");
    await expect(browser.locator(`${COMPOSER_EDITOR} h2`)).toHaveText(
      "Draft heading"
    );
    await expect(
      composer.getByRole("button", "Move block up", { exact: false })
    ).toHaveCount(0);
    await expect(screen.getByRole("button", "Save")).toBeEnabled();
    expect(await count()).toBe(before);
  });

  test("the composer's slash menu opens over the cards around it", async ({
    browser,
    screen,
    library,
  }) => {
    await library.createMany(
      Array.from({ length: 12 }, () => ({
        content: generateTestContent("Neighbour"),
      }))
    );
    await reloadApp(browser);
    const composer = screen.getByRole("group", "Markdown content editor");
    await goToEnd(browser, COMPOSER_EDITOR);
    const blocks = await getBlockEditor(composer);
    await blocks.pressSequentially("/");
    await composer.getByRole("option", "Heading 3").waitFor({
      state: "visible",
    });
    const covered = () =>
      browser.evaluate(() => {
        const list = document.querySelector('[role="listbox"]');
        const room = list?.parentElement?.getBoundingClientRect();
        return [...(list?.children ?? [])].flatMap((option) => {
          const { bottom, left, top, width } = option.getBoundingClientRect();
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
    await expect.poll(covered).toEqual([]);
    await composer.getByRole("option", "Heading 3").click();
    await blocks.pressSequentially("On top");
    await expect(browser.locator(`${COMPOSER_EDITOR} h3`)).toHaveText("On top");

    await browser.keyboard.press("ControlOrMeta+a");
    await browser.keyboard.press("ControlOrMeta+k");
    await screen.getByRole("textbox", "Link URL").waitFor({ state: "visible" });
    const cutOff = () =>
      browser.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".teak-editor-formatting :is(button, input)"
          ),
        ].flatMap((control) => {
          const { height, left, top, width } = control.getBoundingClientRect();
          const middle = top + height / 2;
          return [left + 6, left + width - 6].every((x) =>
            control.contains(document.elementFromPoint(x, middle))
          )
            ? []
            : [control.getAttribute("aria-label") ?? control.textContent];
        })
      );
    await expect.poll(cutOff).toEqual([]);
  });

  test("every slash command shows an icon", async ({
    browser,
    screen,
    library: _library,
  }) => {
    const composer = screen.getByRole("group", "Markdown content editor");
    const blocks = await getBlockEditor(composer);
    await blocks.click();
    await blocks.pressSequentially("/");
    await screen.getByRole("option", "Table").waitFor({ state: "visible" });
    const options = browser.locator('[role="listbox"] [role="option"]');
    const total = await options.count();
    expect(total).toBeGreaterThan(10);
    await expect(
      browser.locator('[role="listbox"] [role="option"]:has(svg)')
    ).toHaveCount(total);
  });
});
